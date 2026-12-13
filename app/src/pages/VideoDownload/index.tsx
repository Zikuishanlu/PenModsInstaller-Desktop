import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANONYMOUS_MAX_QN,
  QUALITY_ORDER,
  describeBiliError,
  formatDuration,
  isBiliQuality,
  parseBiliInput,
  qualityLabel,
  type BiliLocalItem,
  type BiliPlayInfo,
  type BiliTask,
  type BiliVideoInfo,
  type BiliQuality,
} from '../../lib/bilibili';
import { isBiliAvailable, requireBili } from '../../lib/bili-client';
import {
  loadBiliSettings,
  resolveBiliDir,
  saveBiliSettings,
  subscribeBiliSettings,
  type BiliSettings,
} from '../../lib/bili-settings';
import { SESSDATA_KEY, clearSecret, getSecret, setSecret } from '../../lib/secret-store';
import { formatSize } from '../../lib/penmods';
import type { DeviceConnection } from '../../lib/device';
import {
  IconCheck,
  IconFolder,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconVideo,
  IconX,
} from '../../components/icons';
import { baseName, joinPath, useBiliTasks } from './useTasks';
import { BiliBrowser } from '../../components/BiliBrowser';

/**
 * 视频页：粘贴 B站 链接 → 解析 → 选画质 → 下载到电脑 →（可选）推送到词典笔。
 *
 * - 720P 匿名可下（B站 直接给合好的 mp4，不依赖 ffmpeg）
 * - 1080P 需要设置页填 SESSDATA；B站 只给 DASH 双轨，必须本地用 ffmpeg 合并，
 *   机器上没有 ffmpeg 时两条轨都留着并明确提示，不静默丢文件
 * - 下载在主进程跑，切页签/刷新都不会断（App.tsx 的 KeptTab 保活 + 主进程任务）
 */

export interface VideoDownloadProps {
  device: DeviceConnection | null;
  connected: boolean;
  onOpenSettings: () => void;
}

const PHASE_TEXT: Record<BiliTask['phase'], string> = {
  queued: '排队中',
  resolving: '解析中…',
  downloading: '下载中',
  merging: '合并音视频…',
  pushing: '推送到笔',
  done: '已保存',
  failed: '失败',
  cancelled: '已取消',
};

/** 文件大小：下载过程中用来显示「已下 / 总共」 */
function sizeText(t: BiliTask): string {
  if (!t.total) return t.received ? formatSize(t.received) : '';
  return `${formatSize(t.received)} / ${formatSize(t.total)}`;
}

export function VideoDownload({ device, connected, onOpenSettings }: VideoDownloadProps) {
  const available = isBiliAvailable();

  const [input, setInput] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [info, setInfo] = useState<BiliVideoInfo | null>(null);
  const [page, setPage] = useState(1);
  const [qn, setQn] = useState<BiliQuality>(64);
  const [play, setPlay] = useState<BiliPlayInfo | null>(null);
  const [playError, setPlayError] = useState('');
  const [playLoading, setPlayLoading] = useState(false);
  const [hasSessdata, setHasSessdata] = useState(false);
  const [ffmpeg, setFfmpeg] = useState<{ found: boolean; version?: string } | null>(null);
  const [settings, setSettings] = useState<BiliSettings>(loadBiliSettings);
  const [localFiles, setLocalFiles] = useState<BiliLocalItem[]>([]);
  const [notice, setNotice] = useState('');
  /** 浏览 = 内嵌 B站（默认），下载 = 解析链接 + 队列 */
  const [mode, setMode] = useState<'browse' | 'download'>('browse');

  const { tasks, enqueue, cancel, remove, retry, markPushed, patch } = useBiliTasks({
    dir: settings.dir,
    parallel: settings.parallel,
  });

  // ── 设置与登录态 ──
  useEffect(() => subscribeBiliSettings(setSettings), []);

  useEffect(() => {
    if (!available || settings.dir) return;
    void resolveBiliDir(() => requireBili().defaultDir()).then((dir) => {
      if (dir) setSettings((s) => ({ ...s, dir }));
    });
  }, [available, settings.dir]);

  useEffect(() => {
    if (!available) return;
    void getSecret(SESSDATA_KEY).then((v) => setHasSessdata(!!v));
  }, [available, settings]);

  useEffect(() => {
    if (!available) return;
    void requireBili().ffmpeg().then(setFfmpeg).catch(() => setFfmpeg({ found: false }));
  }, [available]);

  // ── 解析 ──
  const doParse = useCallback(async (raw?: string) => {
    if (!available) return;
    setParseError('');
    const text = String(raw ?? input).trim();
    const parsed = parseBiliInput(text);
    if (parsed.kind === 'invalid') {
      setParseError('没认出视频号，支持 BV号 / av号 / 视频链接');
      return;
    }
    setParsing(true);
    try {
      const bili = requireBili();
      const result = await bili.info({ input: text });
      setInfo(result);
      setPage(result.page || 1);
      setPlay(null);
      setPlayError('');
    } catch (e) {
      setInfo(null);
      setParseError(describeBiliError(e));
    } finally {
      setParsing(false);
    }
  }, [available, input]);

  /** 浏览页里点「下载这个视频」：带着链接跳到下载页并立刻解析 */
  const openInDownload = useCallback(
    (url: string) => {
      setInput(url);
      setMode('download');
      void doParse(url);
    },
    [doParse],
  );

  /**
   * 内嵌浏览器的登录态：有 SESSDATA 就写进本机密钥存储（之后按已登录对待，可下 1080P）。
   * 退出登录只在「这份 Cookie 是本页面同步进来的」时才清——否则会把用户在设置页手填的那份也删掉。
   */
  const syncedLoginRef = useRef(false);
  /** 上一次同步过的 SESSDATA，用来跳过重复写入 */
  const lastLoginRef = useRef('');
  const handleBiliLogin = useCallback((sessdata: string) => {
    if (sessdata) {
      // 每次导航都会回调一次：内容没变就别反复写 IndexedDB
      if (syncedLoginRef.current && lastLoginRef.current === sessdata) {
        setHasSessdata(true);
        return;
      }
      lastLoginRef.current = sessdata;
      syncedLoginRef.current = true;
      setHasSessdata(true);
      void setSecret(SESSDATA_KEY, sessdata);
      return;
    }
    if (!syncedLoginRef.current) {
      // 没通过这边登录过：设置页可能手填了 SESSDATA，别动它
      void getSecret(SESSDATA_KEY).then((v) => setHasSessdata(!!v));
      return;
    }
    syncedLoginRef.current = false;
    lastLoginRef.current = '';
    setHasSessdata(false);
    void clearSecret(SESSDATA_KEY);
  }, []);

  const currentPage = useMemo(
    () => info?.pages.find((p) => p.page === page) || info?.pages[0],
    [info, page],
  );

  // 换分P / 换画质 → 重新问一次体积（下载前就能看到多大）
  useEffect(() => {
    if (!available || !info || !currentPage) return;
    let alive = true;
    setPlayLoading(true);
    setPlayError('');
    void (async () => {
      try {
        const sessdata = (await getSecret(SESSDATA_KEY)) || undefined;
        const r = await requireBili().playurl({
          bvid: info.bvid,
          cid: currentPage.cid,
          qn,
          sessdata,
        });
        if (alive) setPlay(r);
      } catch (e) {
        if (alive) {
          setPlay(null);
          setPlayError(describeBiliError(e));
        }
      } finally {
        if (alive) setPlayLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [available, info, currentPage, qn]);

  // 画质可选值：从 accept 里挑认识的，倒序；没登录时 1080P 置灰
  const qualityOptions = useMemo(() => {
    const accept = play?.accept?.length ? play.accept : [64];
    const list = accept.filter(isBiliQuality);
    const uniq = [...new Set(list)].sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b));
    return uniq.length ? uniq : ([64] as BiliQuality[]);
  }, [play]);

  const startDownload = () => {
    if (!info || !currentPage) return;
    enqueue(info, currentPage.page, qn);
  };

  // ── 推送 ──
  const fileSize = useCallback(async (p: string): Promise<number> => {
    const sep = p.includes('\\') ? '\\' : '/';
    const dir = p.split(sep).slice(0, -1).join(sep);
    const items = await requireBili().list({ dir });
    return items.find((i) => i.path === p)?.size || 0;
  }, []);

  /** 笔上剩余空间（拿不到就不拦，交给推送自己报错） */
  const penFree = useCallback(async (dir: string): Promise<number | null> => {
    if (!device) return null;
    try {
      const out = await device.shellCommand(`df -k "${dir}" 2>/dev/null || df -k /userdisk 2>/dev/null`);
      const line = out.split(/\r?\n/).find((l) => /\d/.test(l) && !/^Filesystem/i.test(l));
      const cols = (line || '').trim().split(/\s+/);
      // busybox df: Filesystem 1K-blocks Used Available Use% Mounted
      const avail = Number(cols[3]);
      return Number.isFinite(avail) && avail > 0 ? avail * 1024 : null;
    } catch {
      return null;
    }
  }, [device]);

  const pushTask = useCallback(
    async (task: BiliTask) => {
      if (!device || !connected) {
        setNotice('设备未连接，先连上词典笔再推送');
        return;
      }
      if (!task.localPath) return;
      patch(task.taskId, { phase: 'pushing', pct: 0, error: undefined });
      try {
        const size = (await fileSize(task.localPath)) || task.total;
        if (!size) throw new Error('读不到文件大小，重新下载一次吧');
        const free = await penFree(settings.deviceDir);
        if (free !== null && size > free) {
          throw new Error(`笔上空间不够：需要 ${formatSize(size)}，只剩 ${formatSize(free)}`);
        }
        if (device.mkdirp) await device.mkdirp(settings.deviceDir);
        else await device.shellCommand(`mkdir -p "${settings.deviceDir}"`);
        if (!device.pushFileFrom) throw new Error('当前连接方式不支持分块推送，请更新安装器');

        const bili = requireBili();
        await device.pushFileFrom(
          joinPath(settings.deviceDir, baseName(task.localPath)),
          { size, read: (offset, length) => bili.read({ path: task.localPath!, offset, length }) },
          (pct) => patch(task.taskId, { pct }),
        );
        patch(task.taskId, { phase: 'done', pct: 100 });
        markPushed(task.taskId, true);
        setNotice(`已推到笔：${settings.deviceDir}/${baseName(task.localPath)}`);
      } catch (e) {
        patch(task.taskId, { phase: 'done', error: describeBiliError(e) });
        setNotice('');
      }
    },
    [device, connected, fileSize, penFree, settings.deviceDir, patch, markPushed],
  );

  // 自动推送（设置里开了才走）：只推合并好的成品，未合并的两条轨不自动推
  useEffect(() => {
    if (!settings.autoPush || !connected || !device) return;
    const next = tasks.find((t) => t.phase === 'done' && t.localPath && !t.pushed && t.merged !== false && t.pct === 100);
    if (next) void pushTask(next);
  }, [tasks, settings.autoPush, connected, device, pushTask]);

  // ── 本机已下载 ──
  const refreshLocal = useCallback(async () => {
    if (!available || !settings.dir) return;
    try {
      const items = await requireBili().list({ dir: settings.dir });
      setLocalFiles(items.slice(0, 50));
    } catch {
      setLocalFiles([]);
    }
  }, [available, settings.dir]);

  useEffect(() => {
    void refreshLocal();
  }, [refreshLocal, tasks.filter((t) => t.phase === 'done').length]);

  const changeDir = async () => {
    try {
      const dir = await requireBili().pickDir();
      if (dir) saveBiliSettings({ dir });
    } catch (e) {
      setNotice(describeBiliError(e));
    }
  };

  const revealFile = async (p: string) => {
    try { await requireBili().reveal({ path: p }); } catch { /* 资源管理器没起来就算了 */ }
  };

  const deleteFile = async (p: string) => {
    if (!window.confirm(`删除本机的 ${baseName(p)}？\n（只删电脑上的文件，笔上的不动）`)) return;
    try {
      await requireBili().delete({ path: p });
      await refreshLocal();
    } catch (e) {
      setNotice(describeBiliError(e));
    }
  };

  const totalSize = localFiles.reduce((s, f) => s + f.size, 0);
  const needLogin = qn > ANONYMOUS_MAX_QN && !hasSessdata;
  const downgraded = play && play.quality && play.quality < qn;

  if (!available) {
    return (
      <section className="card">
        <div className="flex items-center gap-2 mb-2">
          <IconVideo className="w-4 h-4 text-[#64748b]" />
          <h2 className="text-sm font-semibold text-[#0f172a]">视频下载</h2>
        </div>
        <p className="text-xs text-[#64748b]">
          这个功能要写到电脑硬盘、还要给 CDN 带固定 Referer，只能在本程序的桌面版里用。
          当前是网页版，请下载桌面端安装器。
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-[#0f172a] flex items-center gap-1.5">
            <IconVideo className="w-4 h-4" /> 视频
          </h2>
          <p className="text-[11px] text-[#94a3b8] mt-0.5">
            浏览页就是个 B站 客户端：刷推荐、搜索、登录都在里面；看到想留的片子点「下载这个视频」。
          </p>
        </div>
        <div className="flex items-center gap-1 bg-[#f1f5f9] rounded-lg p-0.5 flex-shrink-0">
          {([
            { id: 'browse', label: '浏览' },
            { id: 'download', label: '下载' },
          ] as const).map((m) => (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={`text-[11px] px-3 py-1 rounded-md transition-colors ${
                mode === m.id
                  ? 'bg-white text-[#0f172a] font-medium shadow-sm'
                  : 'text-[#64748b] hover:text-[#0f172a]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* 两个面板都常驻：切回来时 B站 页面还停在原处，不用重新加载 */}
      <div className={mode === 'browse' ? '' : 'hidden'}>
        <BiliBrowser onDownload={openInDownload} onLogin={handleBiliLogin} />
      </div>

      <div className={mode === 'download' ? 'space-y-4' : 'hidden'}>

      {/* 输入 */}
      <section className="card space-y-3">
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void doParse(); }}
            placeholder="BV号 / av号 / 视频链接 / b23.tv 短链"
            spellCheck={false}
            className="flex-1 px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
          />
          <button
            onClick={() => void doParse()}
            disabled={parsing || !input.trim()}
            className="text-[11px] px-4 py-2 bg-[#0f172a] text-white rounded-lg hover:bg-[#1e293b] disabled:opacity-40 flex items-center gap-1 flex-shrink-0"
          >
            {parsing ? <IconRefresh className="w-3.5 h-3.5 animate-spin" /> : null}
            {parsing ? '解析中…' : '解析'}
          </button>
        </div>
        {parseError && (
          <p className="text-[11px] text-[#dc2626] bg-[#fef2f2] border border-[#fecaca] rounded-lg px-2.5 py-1.5">
            {parseError}
          </p>
        )}
      </section>

      {/* 解析结果 */}
      {info && (
        <section className="card space-y-4">
          <div className="flex gap-3">
            {info.pic ? (
              <img
                src={info.pic}
                alt=""
                referrerPolicy="no-referrer"
                className="w-20 h-[45px] rounded object-cover bg-[#f1f5f9] flex-shrink-0"
                onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
              />
            ) : (
              <div className="w-20 h-[45px] rounded bg-[#f1f5f9] flex-shrink-0" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-[#0f172a] leading-snug line-clamp-2">{info.title}</p>
              <p className="text-[11px] text-[#94a3b8] mt-1">
                {info.ownerName || '未知UP主'} · {formatDuration(info.duration)} · {info.bvid}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {info.pages.length > 1 && (
              <div>
                <label className="text-[10px] text-[#94a3b8] block mb-1">分P</label>
                <select
                  value={page}
                  onChange={(e) => setPage(Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] bg-white max-w-[16rem]"
                >
                  {info.pages.map((p) => (
                    <option key={p.page} value={p.page}>
                      P{p.page} {p.part}（{formatDuration(p.duration)}）
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="text-[10px] text-[#94a3b8] block mb-1">画质</label>
              <select
                value={qn}
                onChange={(e) => setQn(Number(e.target.value) as BiliQuality)}
                className="px-2.5 py-1.5 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] bg-white"
              >
                {qualityOptions.map((q) => {
                  const locked = q > ANONYMOUS_MAX_QN && !hasSessdata;
                  return (
                    <option key={q} value={q} disabled={locked}>
                      {qualityLabel(q)}
                      {locked ? '（需要登录）' : ''}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="flex-1 min-w-[8rem]">
              <p className="text-[11px] text-[#64748b]">
                {playLoading
                  ? '正在取体积…'
                  : play
                    ? `约 ${formatSize(play.size)}${play.mode === 'dash' ? '（音视频分离，需 ffmpeg 合并）' : '（单个 mp4，含声音）'}`
                    : '—'}
              </p>
            </div>

            <button
              onClick={startDownload}
              className="text-[11px] px-4 py-2 bg-[#2563eb] text-white rounded-lg hover:bg-[#1d4ed8] flex items-center gap-1"
            >
              <IconUpload className="w-3.5 h-3.5" /> 下载 {qualityLabel(qn)}
            </button>
          </div>

          {needLogin && (
            <p className="text-[11px] text-[#d97706] bg-[#fffbeb] border border-[#fde68a] rounded-lg px-2.5 py-1.5">
              1080P 需要登录：{hasSessdata ? '已保存 SESSDATA 但还没被识别' : '去设置填 SESSDATA'}
              <button onClick={onOpenSettings} className="ml-1 underline hover:text-[#b45309]">打开设置</button>
            </p>
          )}
          {!needLogin && !hasSessdata && qn <= ANONYMOUS_MAX_QN && (
            <p className="text-[10px] text-[#94a3b8]">
              匿名下载最高 720P。要 1080P 请在
              <button onClick={onOpenSettings} className="mx-0.5 text-[#2563eb] hover:underline">设置里填 SESSDATA</button>
              。
            </p>
          )}
          {downgraded && (
            <p className="text-[11px] text-[#d97706]">
              当前账号只能拿到 {qualityLabel(play!.quality)}，选 {qualityLabel(qn)} 也需要登录。
            </p>
          )}
          {playError && <p className="text-[11px] text-[#dc2626]">{playError}</p>}
          {ffmpeg?.found === false && (
            <p className="text-[10px] text-[#94a3b8]">
              本机没检测到 ffmpeg：1080P 会下载视频和音频两个文件但不合并（设置页可重新检测）。
            </p>
          )}
        </section>
      )}

      {/* 队列 */}
      {tasks.length > 0 && (
        <section className="card !p-0 overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-3 border-b border-[#e2e8f0]">
            <span className="text-xs font-medium text-[#0f172a]">下载队列</span>
            <span className="text-[10px] text-[#94a3b8]">{tasks.length} 个任务</span>
            <span className="ml-auto text-[10px] text-[#94a3b8]">同时下载 {settings.parallel} 个</span>
          </div>
          <div className="divide-y divide-[#e2e8f0]">
            {tasks.map((t) => {
              const busy = t.phase === 'resolving' || t.phase === 'downloading' || t.phase === 'merging' || t.phase === 'pushing';
              const mergedHint = t.phase === 'done' && t.merged === false;
              return (
                <div key={t.taskId} className="px-5 py-3 space-y-2" data-bili-task={t.phase}>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-[#0f172a] truncate flex-1">
                      {t.title}
                      <span className="text-[#94a3b8] font-normal"> · P{t.page} · {qualityLabel(t.qn)}</span>
                    </span>
                    {t.pushed && (
                      <span className="text-[10px] text-[#059669] flex items-center gap-0.5">
                        <IconCheck className="w-3 h-3" /> 已推到笔
                      </span>
                    )}
                    <span className="text-[10px] text-[#64748b] flex-shrink-0">
                      {PHASE_TEXT[t.phase]}
                      {t.phase === 'downloading' || t.phase === 'pushing' ? ` ${t.pct}%` : ''}
                    </span>
                  </div>

                  {busy && (
                    <div className="progress-track">
                      <div className="progress-bar" style={{ width: `${Math.max(2, t.pct)}%` }} />
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-[10px] text-[#94a3b8]">{sizeText(t)}</span>
                    {mergedHint && (
                      <span className="text-[10px] text-[#d97706]">已下载视频轨与音频轨，未合并（没有 ffmpeg）</span>
                    )}
                    {t.error && <span className="text-[10px] text-[#dc2626]">{t.error}</span>}

                    <div className="ml-auto flex items-center gap-2">
                      {busy && t.phase !== 'pushing' && (
                        <button onClick={() => void cancel(t.taskId)}
                          className="text-[10px] px-2 py-1 border border-[#e2e8f0] rounded-md text-[#64748b] hover:bg-[#f8fafc]">
                          取消
                        </button>
                      )}
                      {(t.phase === 'failed' || t.phase === 'cancelled') && (
                        <>
                          <button onClick={() => retry(t.taskId)}
                            className="text-[10px] px-2 py-1 border border-[#e2e8f0] rounded-md text-[#334155] hover:bg-[#f8fafc]">
                            重试
                          </button>
                          <button onClick={() => void remove(t.taskId)}
                            className="text-[10px] px-2 py-1 border border-[#e2e8f0] rounded-md text-[#64748b] hover:bg-[#f8fafc]">
                            移除
                          </button>
                        </>
                      )}
                      {t.phase === 'done' && t.localPath && (
                        <>
                          <button
                            onClick={() => void pushTask(t)}
                            disabled={!connected || t.merged === false}
                            title={!connected ? '未连接设备' : t.merged === false ? '未合并，先装 ffmpeg' : '推送到词典笔'}
                            className="text-[10px] px-2 py-1 bg-[#0f172a] text-white rounded-md hover:bg-[#1e293b] disabled:opacity-40"
                          >
                            {connected ? (t.pushed ? '再推一次' : '推送') : '未连接设备'}
                          </button>
                          <button onClick={() => void revealFile(t.localPath!)}
                            className="text-[10px] px-2 py-1 border border-[#e2e8f0] rounded-md text-[#64748b] hover:bg-[#f8fafc]">
                            打开位置
                          </button>
                          <button onClick={() => void deleteFile(t.localPath!)}
                            className="text-[10px] px-2 py-1 border border-[#fecaca] rounded-md text-[#dc2626] hover:bg-[#fef2f2]">
                            删除
                          </button>
                        </>
                      )}
                      {t.phase === 'queued' && (
                        <button onClick={() => void remove(t.taskId)}
                          className="text-[10px] px-2 py-1 border border-[#e2e8f0] rounded-md text-[#64748b] hover:bg-[#f8fafc]">
                          移除
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {notice && (
        <div className="text-[11px] text-[#334155] bg-[#f8fafc] border border-[#e2e8f0] rounded-lg px-3 py-2 flex items-center gap-2">
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice('')} className="text-[#94a3b8] hover:text-[#64748b]">
            <IconX className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* 本机文件 */}
      <section className="card !p-0 overflow-hidden">
        <div className="flex items-center gap-2 px-5 py-3 border-b border-[#e2e8f0]">
          <IconFolder className="w-3.5 h-3.5 text-[#64748b]" />
          <span className="text-xs font-medium text-[#0f172a]">已下载</span>
          <span className="text-[10px] text-[#94a3b8]">{localFiles.length} 个 · {formatSize(totalSize)}</span>
          <button onClick={() => void refreshLocal()}
            className="ml-auto text-[10px] text-[#2563eb] hover:underline flex items-center gap-1">
            <IconRefresh className="w-3 h-3" /> 刷新
          </button>
        </div>
        {localFiles.length === 0 ? (
          <p className="px-5 py-6 text-[11px] text-[#94a3b8]">这个目录里还没有视频。</p>
        ) : (
          <div className="divide-y divide-[#e2e8f0] max-h-64 overflow-auto">
            {localFiles.map((f) => (
              <div key={f.path} className="flex items-center gap-2 px-5 py-2">
                <span className="text-[11px] text-[#0f172a] truncate flex-1">{f.name}</span>
                <span className="text-[10px] text-[#94a3b8] flex-shrink-0">{formatSize(f.size)}</span>
                <button onClick={() => void revealFile(f.path)}
                  className="text-[10px] px-2 py-0.5 border border-[#e2e8f0] rounded-md text-[#64748b] hover:bg-[#f8fafc]">
                  位置
                </button>
                <button onClick={() => void deleteFile(f.path)}
                  className="text-[10px] px-1.5 py-0.5 border border-[#fecaca] rounded-md text-[#dc2626] hover:bg-[#fef2f2]">
                  <IconTrash className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 底部：保存目录 */}
      <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#94a3b8] px-1">
        <span>保存到</span>
        <code className="bg-[#f1f5f9] text-[#334155] px-1.5 py-0.5 rounded max-w-[22rem] truncate">
          {settings.dir || '（还没设）'}
        </code>
        <button onClick={() => void changeDir()} className="text-[#2563eb] hover:underline">更改</button>
        <span className="text-[#cbd5e1]">·</span>
        <span>笔上目录</span>
        <code className="bg-[#f1f5f9] text-[#334155] px-1.5 py-0.5 rounded">{settings.deviceDir}</code>
      </div>
      </div>
    </div>
  );
}

export default VideoDownload;
