import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANONYMOUS_MAX_QN,
  PLAY_MAX_QN,
  QUALITY_ORDER,
  biliVideoUrl,
  describeBiliError,
  feedItemToInfo,
  isBiliQuality,
  parseBiliInput,
  qualityLabel,
  type BiliFeedItem,
  type BiliLocalItem,
  type BiliPlayInfo,
  type BiliQuality,
  type BiliStreamInfo,
  type BiliTask,
  type BiliVideoInfo,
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
import { baseName, joinPath, useBiliTasks } from './useTasks';
import { BiliBrowser } from '../../components/BiliBrowser';
import { DiscoverFeed } from './DiscoverFeed';
import { PlayerView } from './PlayerView';
import { DownloadPanel } from './DownloadPanel';
import { BiliTvMark, IconCompass, IconDownload, IconFlame, IconGlobe, IconSearch } from './bili-ui';
import { IconRefresh } from '../../components/icons';

/**
 * 视频页（Bili 放映厅）
 *
 * 设计思路：把 B站 的能力拆成三个自然衔接的视图，共用顶部同一套「搜索 / 链接解析 / 登录态 / 任务」入口，
 * 视觉上沿用全应用的浅色胶囊体系，以 B站 蓝（#00a1d6）与淡青蓝胶囊作点缀：
 *   - 发现：热门推荐 + 搜索结果（原生卡片流），点开即在应用内播放
 *   - 播放：原生 <video> 播放器（720P 内免登录），带分P、清晰度与相关推荐；1080P 可下载观看
 *   - 下载：解析链接 → 选画质 → 队列 → 推送到词典笔 / 管理本机文件
 *   - 网页版：保留内嵌 B站 页面，负责登录同步、弹幕评论与原生播放器的兜底
 *
 * 数据与下载都在主进程（`electron/bili.cjs`）完成：切换应用页签不会打断下载。
 */

export interface VideoDownloadProps {
  device: DeviceConnection | null;
  connected: boolean;
  onOpenSettings: () => void;
}

type View = 'discover' | 'downloads' | 'web';

const FALLBACK_HOTWORDS = ['音乐现场', '单机游戏', '知识科普', '美食制作', '纪录片', '动画番剧'];

function busyOf(phase: BiliTask['phase']): boolean {
  return phase === 'queued' || phase === 'resolving' || phase === 'downloading' || phase === 'merging' || phase === 'pushing';
}

export function VideoDownload({ device, connected, onOpenSettings }: VideoDownloadProps) {
  const available = isBiliAvailable();

  // ── 顶部入口 ──
  const [view, setView] = useState<View>('discover');
  const [heroInput, setHeroInput] = useState('');
  const [heroError, setHeroError] = useState('');
  const [openLoading, setOpenLoading] = useState(false);
  const [hotwords, setHotwords] = useState<string[]>(FALLBACK_HOTWORDS);

  // ── 发现流 ──
  const [feedMode, setFeedMode] = useState<'hot' | 'search'>('hot');
  const [keyword, setKeyword] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  // ── 原生播放器 ──
  const [playerInfo, setPlayerInfo] = useState<BiliVideoInfo | null>(null);
  const [playerMeta, setPlayerMeta] = useState<{ play: number; pubdate: number } | null>(null);
  const [playerPage, setPlayerPage] = useState(1);
  const [playerQn, setPlayerQn] = useState<BiliQuality>(64);
  const [stream, setStream] = useState<BiliStreamInfo | null>(null);
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamError, setStreamError] = useState('');
  const [streamReloadKey, setStreamReloadKey] = useState(0);
  const [related, setRelated] = useState<BiliFeedItem[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const playerSeqRef = useRef(0);

  // ── 网页版 ──
  const [webTarget, setWebTarget] = useState<{ url: string; nonce: number }>({ url: '', nonce: 0 });

  // ── 设置与登录态 ──
  const [hasSessdata, setHasSessdata] = useState(false);
  const [ffmpeg, setFfmpeg] = useState<{ found: boolean; version?: string } | null>(null);
  const [settings, setSettings] = useState<BiliSettings>(loadBiliSettings);
  const [localFiles, setLocalFiles] = useState<BiliLocalItem[]>([]);
  const [notice, setNotice] = useState('');

  // ── 下载解析 ──
  const [dlInput, setDlInput] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [dlInfo, setDlInfo] = useState<BiliVideoInfo | null>(null);
  const [dlPage, setDlPage] = useState(1);
  const [dlQn, setDlQn] = useState<BiliQuality>(64);
  const [dlPlay, setDlPlay] = useState<BiliPlayInfo | null>(null);
  const [dlPlayError, setDlPlayError] = useState('');
  const [dlPlayLoading, setDlPlayLoading] = useState(false);

  const { tasks, enqueue, cancel, remove, retry, markPushed, patch } = useBiliTasks({
    dir: settings.dir,
    parallel: settings.parallel,
  });

  // ── 设置与登录态同步 ──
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

  // 热搜词（拿不到就保留兜底词）
  useEffect(() => {
    if (!available) return;
    let alive = true;
    void requireBili().hotwords().then((r) => {
      if (!alive) return;
      const list = (r?.items || []).map((x) => x.keyword).filter(Boolean).slice(0, 8);
      if (list.length) setHotwords(list);
    }).catch(() => { /* 用兜底词 */ });
    return () => { alive = false; };
  }, [available]);

  // 轻提示自动消失
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  // ── 内嵌浏览器的登录态同步 ──
  // 有 SESSDATA 就写进本机密钥存储（1080P 下载与播放器复用）。
  // 退出登录只在「这份 Cookie 是本页面同步进来的」时才清，避免误删用户在设置页手填的那份。
  const syncedLoginRef = useRef(false);
  const lastLoginRef = useRef('');
  const handleBiliLogin = useCallback((sessdata: string) => {
    if (sessdata) {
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
      void getSecret(SESSDATA_KEY).then((v) => setHasSessdata(!!v));
      return;
    }
    syncedLoginRef.current = false;
    lastLoginRef.current = '';
    setHasSessdata(false);
    void clearSecret(SESSDATA_KEY);
  }, []);

  // ── 播放器：打开 / 关闭 / 切集 / 切清晰度 ──
  const beginPlayer = useCallback((info: BiliVideoInfo, meta: { play: number; pubdate: number } | null) => {
    const seq = ++playerSeqRef.current;
    setView('discover');
    setHeroError('');
    setPlayerInfo(info);
    setPlayerMeta(meta);
    setPlayerPage((info as BiliVideoInfo & { page?: number }).page || 1);
    setPlayerQn(64);
    setStream(null);
    setStreamError('');
    setRelated([]);
    setRelatedLoading(true);
    void (async () => {
      try {
        const rel = await requireBili().related({ bvid: info.bvid });
        if (playerSeqRef.current === seq) setRelated(rel.items || []);
      } catch {
        if (playerSeqRef.current === seq) setRelated([]);
      } finally {
        if (playerSeqRef.current === seq) setRelatedLoading(false);
      }
    })();
  }, []);

  const closePlayer = useCallback(() => {
    playerSeqRef.current += 1;
    setPlayerInfo(null);
    setPlayerMeta(null);
    setStream(null);
    setStreamError('');
    setStreamLoading(false);
    setRelated([]);
    setRelatedLoading(false);
  }, []);

  /** 从发现流点开一个视频：先用卡片信息秒开，再后台补全分P与准确标题 */
  const openFeedItem = useCallback((item: BiliFeedItem) => {
    beginPlayer(feedItemToInfo(item), { play: item.play, pubdate: item.pubdate });
    const seq = playerSeqRef.current;
    void (async () => {
      try {
        const info = await requireBili().info({ input: item.bvid });
        if (playerSeqRef.current === seq) setPlayerInfo(info);
      } catch {
        // 详情补全失败时保留占位信息；没有 cid 的（搜索结果）没法取流，给出明确错误
        if (playerSeqRef.current === seq && !item.cid) {
          setStreamError('读取视频信息失败，请稍后重试，或用网页版播放');
        }
      }
    })();
  }, [beginPlayer]);

  /** 顶部输入框：认出 BV号 / 链接就直接打开播放，否则当作搜索 */
  const submitHero = useCallback(async () => {
    const text = heroInput.trim();
    if (!text) return;
    const parsed = parseBiliInput(text);
    if (parsed.kind === 'invalid') {
      setHeroError('');
      setKeyword(text);
      setFeedMode('search');
      closePlayer();
      setView('discover');
      return;
    }
    setHeroError('');
    setOpenLoading(true);
    try {
      const info = await requireBili().info({ input: text });
      beginPlayer(info, null);
    } catch (e) {
      setHeroError(describeBiliError(e));
    } finally {
      setOpenLoading(false);
    }
  }, [heroInput, beginPlayer, closePlayer]);

  const pickHotword = useCallback((kw: string) => {
    setHeroInput(kw);
    setHeroError('');
    setKeyword(kw);
    setFeedMode('search');
    setRefreshKey((k) => k + 1);
    closePlayer();
    setView('discover');
  }, [closePlayer]);

  const showHotFeed = useCallback(() => {
    setHeroInput('');
    setHeroError('');
    setKeyword('');
    setFeedMode('hot');
    setRefreshKey((k) => k + 1);
    closePlayer();
    setView('discover');
  }, [closePlayer]);

  const playerCid = useMemo(() => {
    if (!playerInfo) return 0;
    const pg = playerInfo.pages.find((p) => p.page === playerPage) || playerInfo.pages[0];
    return pg?.cid || 0;
  }, [playerInfo, playerPage]);

  // 取流：bvid / cid / 清晰度变化或手动重试时重新向主进程要播放地址
  useEffect(() => {
    if (!available || !playerInfo || !playerCid) return;
    let alive = true;
    setStreamLoading(true);
    setStreamError('');
    setStream(null);
    void (async () => {
      try {
        const sessdata = (await getSecret(SESSDATA_KEY)) || undefined;
        const st = await requireBili().stream({ bvid: playerInfo.bvid, cid: playerCid, qn: playerQn, sessdata });
        if (!alive) return;
        setStream(st);
        if (st.playable) {
          const allowed = (st.accept?.length ? st.accept : [64])
            .filter(isBiliQuality)
            .filter((q) => q <= PLAY_MAX_QN);
          if (allowed.length && !allowed.includes(playerQn)) setPlayerQn(allowed[0]);
        }
      } catch (e) {
        if (alive) setStreamError(describeBiliError(e));
      } finally {
        if (alive) setStreamLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [available, playerInfo, playerCid, playerQn, streamReloadKey]);

  const retryStream = useCallback(() => setStreamReloadKey((k) => k + 1), []);

  const openWeb = useCallback((url?: string) => {
    setWebTarget((prev) => ({ url: url || 'https://www.bilibili.com/', nonce: prev.nonce + 1 }));
    setView('web');
  }, []);

  // ── 下载：解析 ──
  const doParse = useCallback(async (raw?: string) => {
    if (!available) return;
    setParseError('');
    const text = String(raw ?? dlInput).trim();
    const parsed = parseBiliInput(text);
    if (parsed.kind === 'invalid') {
      setParseError('没认出视频号，支持 BV号 / av号 / 视频链接 / b23.tv 短链');
      return;
    }
    setParsing(true);
    try {
      const result = await requireBili().info({ input: text });
      setDlInfo(result);
      setDlPage(result.page || 1);
      setDlPlay(null);
      setDlPlayError('');
    } catch (e) {
      setDlInfo(null);
      setParseError(describeBiliError(e));
    } finally {
      setParsing(false);
    }
  }, [available, dlInput]);

  /** 跳转到下载页并立刻解析：网页版点「下载这个视频」、播放器点「下载」都走这里 */
  const openInDownload = useCallback((url: string) => {
    setDlInput(url);
    closePlayer();
    setView('downloads');
    void doParse(url);
  }, [doParse, closePlayer]);

  const currentDlPage = useMemo(
    () => dlInfo?.pages.find((p) => p.page === dlPage) || dlInfo?.pages[0],
    [dlInfo, dlPage],
  );

  // 换分P / 换画质 → 重新问一次体积（下载前就能看到多大）
  useEffect(() => {
    if (!available || !dlInfo || !currentDlPage) return;
    let alive = true;
    setDlPlayLoading(true);
    setDlPlayError('');
    void (async () => {
      try {
        const sessdata = (await getSecret(SESSDATA_KEY)) || undefined;
        const r = await requireBili().playurl({ bvid: dlInfo.bvid, cid: currentDlPage.cid, qn: dlQn, sessdata });
        if (alive) setDlPlay(r);
      } catch (e) {
        if (alive) {
          setDlPlay(null);
          setDlPlayError(describeBiliError(e));
        }
      } finally {
        if (alive) setDlPlayLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [available, dlInfo, currentDlPage, dlQn]);

  const qualityOptions = useMemo(() => {
    const accept = dlPlay?.accept?.length ? dlPlay.accept : [64];
    const list = accept.filter(isBiliQuality);
    const uniq = [...new Set(list)].sort((a, b) => QUALITY_ORDER.indexOf(b) - QUALITY_ORDER.indexOf(a));
    return uniq.length ? uniq : ([64] as BiliQuality[]);
  }, [dlPlay]);

  const startDownload = () => {
    if (!dlInfo || !currentDlPage) return;
    enqueue(dlInfo, currentDlPage.page, dlQn);
    setNotice(`已加入下载队列：${dlInfo.title}（${qualityLabel(dlQn)}）`);
  };

  // ── 推送到词典笔 ──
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

  const pushTask = useCallback(async (task: BiliTask) => {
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
  }, [device, connected, fileSize, penFree, settings.deviceDir, patch, markPushed]);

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

  const doneCount = tasks.filter((t) => t.phase === 'done').length;
  useEffect(() => {
    void refreshLocal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshLocal, doneCount]);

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

  // ── 派生状态 ──
  const totalLocalSize = localFiles.reduce((s, f) => s + f.size, 0);
  const busyCount = tasks.filter((t) => busyOf(t.phase)).length;
  const needLogin = dlQn > ANONYMOUS_MAX_QN && !hasSessdata;
  const downgraded = !!dlPlay && !!dlPlay.quality && dlPlay.quality < dlQn;
  /** 播放中：收起热搜词并压缩头部留白，把纵向空间让给播放器 */
  const inPlayer = view === 'discover' && !!playerInfo;

  // 非桌面端（纯网页）：给出明确说明
  if (!available) {
    return (
      <section className="card overflow-hidden">
        <div className="relative flex flex-col items-center px-4 py-8 text-center">
          <BiliTvMark className="h-14 w-14" />
          <h2 className="mt-4 text-[16px] font-semibold text-[#38414f]">Bili 放映厅需要在桌面端使用</h2>
          <p className="mt-2 max-w-md text-xs leading-relaxed text-[#8a92a0]">
            在线播放、下载到硬盘、推送到词典笔都依赖桌面端能力（本地媒体代理、文件系统与固定 Referer）。
            当前是网页版，请下载桌面端安装器后再体验。
          </p>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      {/* ═══════════ 顶部一体化入口：品牌 + 搜索/链接解析 + 登录态 + 任务 ═══════════ */}
      <section className="card overflow-hidden !p-0 rise-in">
        <div className={`relative overflow-hidden px-5 transition-[padding] duration-300 md:px-6 ${inPlayer ? 'py-4 md:py-4' : 'py-5 md:py-6'}`}>
          <div className="relative flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="flex min-w-0 items-center gap-3">
              <BiliTvMark className="h-11 w-11" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[17px] font-semibold tracking-tight text-[#38414f]">Bili 放映厅</h1>
                  <span className="badge badge-pink">bilibili</span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-[#8a92a0]">发现好视频，在线播放，或下载装进词典笔</p>
              </div>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              {hasSessdata ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#b3ecd9] bg-[#e6fbf3] px-3 py-1.5 text-[11px] font-medium text-[#0d8a68]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#0e9f7a]" />
                  已登录 · 1080P 可用
                </span>
              ) : (
                <button type="button" onClick={() => openWeb()} className="chip chip-pink">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#00a1d6]" />
                  未登录 · 去网页版登录
                </button>
              )}
              {tasks.length > 0 && (
                <button type="button" onClick={() => setView('downloads')} className="btn btn-ghost btn-xs">
                  <IconDownload className="h-3.5 w-3.5" />
                  {busyCount > 0 ? `${busyCount} 个任务进行中` : `已下载 ${tasks.length} 个`}
                </button>
              )}
            </div>
          </div>

          {/* 搜索 / 链接解析二合一 */}
          <div className="relative mt-4 flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#9aa2b0]">
                <IconSearch className="h-[18px] w-[18px]" />
              </span>
              <input
                value={heroInput}
                onChange={(e) => { setHeroInput(e.target.value); if (heroError) setHeroError(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitHero(); }}
                placeholder="搜索视频或 UP 主，也可以直接粘贴 BV号 / 视频链接"
                spellCheck={false}
                className="h-12 w-full rounded-2xl pl-11 pr-4 text-[13px] shadow-[0_10px_30px_-18px_rgba(74,88,124,0.16)]"
              />
            </div>
            <button
              type="button"
              onClick={() => void submitHero()}
              disabled={!heroInput.trim() || openLoading}
              className="btn btn-primary h-12 flex-shrink-0 rounded-2xl px-6 text-[13px]"
            >
              {openLoading
                ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                : <IconSearch className="h-4 w-4" />}
              {openLoading ? '打开中…' : '搜索 / 播放'}
            </button>
          </div>

          {heroError && (
            <p className="relative mt-2.5 flex items-start gap-2 rounded-xl border border-[#f6d5d5] bg-[#fdeeee] px-3 py-2 text-[11px] leading-relaxed text-[#cf4a4a]">
              <span className="mt-px">⚠</span>
              <span className="flex-1">{heroError}</span>
              <button type="button" onClick={() => setHeroError('')} className="flex-shrink-0 text-[#c9a0a0] hover:text-[#cf4a4a]">✕</button>
            </p>
          )}

          {/* 热搜词（播放中收起，把注意力留给画面） */}
          {!inPlayer && (
            <div className="relative mt-3.5 flex items-center gap-2 overflow-x-auto pb-0.5 scrollbar-none">
              <span className="flex flex-shrink-0 items-center gap-1 text-[11px] font-medium text-[#008fc0]">
                <IconFlame className="h-3.5 w-3.5" />
                大家在搜
              </span>
              {hotwords.map((kw) => (
                <button key={kw} type="button" onClick={() => pickHotword(kw)} className="chip chip-pink flex-shrink-0">
                  {kw}
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* ═══════════ 视图切换 ═══════════ */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-0.5">
        <div className="segmented">
          <button
            type="button"
            className={view === 'discover' ? 'active' : ''}
            onClick={() => { if (playerInfo) closePlayer(); setView('discover'); }}
          >
            <IconCompass className="h-3.5 w-3.5" />
            发现
          </button>
          <button
            type="button"
            className={view === 'downloads' ? 'active' : ''}
            onClick={() => { setView('downloads'); }}
          >
            <IconDownload className="h-3.5 w-3.5" />
            下载
            {tasks.length > 0 && (
              <span className="ml-0.5 rounded-full bg-[#ccecf7] px-1.5 text-[10px] font-semibold leading-4 text-[#008fc0]">{tasks.length}</span>
            )}
          </button>
          <button
            type="button"
            className={view === 'web' ? 'active' : ''}
            onClick={() => setView('web')}
          >
            <IconGlobe className="h-3.5 w-3.5" />
            网页版
          </button>
        </div>
        <span className="hidden text-[11px] text-[#9aa2b0] md:inline">
          {view === 'web'
            ? '完整的 B站 网页：登录、弹幕、评论与动态都在这里'
            : view === 'downloads'
              ? '解析链接 → 选择画质 → 下载 → 推送到词典笔'
              : playerInfo
                ? '正在应用内播放 · 可切换分P与清晰度'
                : feedMode === 'search'
                  ? '搜索结果的视频同样支持在线播放与下载'
                  : '点击任意视频卡片即可在这里直接播放'}
        </span>
        {view === 'discover' && feedMode === 'search' && !playerInfo && (
          <button type="button" onClick={showHotFeed} className="btn btn-ghost btn-xs ml-auto">
            <IconRefresh className="h-3 w-3" />
            回到热门
          </button>
        )}
      </div>

      {/* ═══════════ 内容区 ═══════════ */}
      {view === 'discover' && (
        playerInfo ? (
          <PlayerView
            info={playerInfo}
            meta={playerMeta}
            page={playerPage}
            onPageChange={setPlayerPage}
            stream={stream}
            loading={streamLoading || (!playerCid && !streamError)}
            error={streamError}
            qn={playerQn}
            onQnChange={setPlayerQn}
            onRetry={retryStream}
            onPlaybackError={(msg) => { setStream(null); setStreamError(msg); }}
            onBack={closePlayer}
            onDownload={() => openInDownload(biliVideoUrl(playerInfo.bvid, playerPage))}
            onOpenWeb={() => openWeb(biliVideoUrl(playerInfo.bvid, playerPage))}
            onOpenExternal={() => window.penmodsDesktop?.openExternal(biliVideoUrl(playerInfo.bvid, playerPage))}
            related={related}
            relatedLoading={relatedLoading}
            onOpenRelated={openFeedItem}
          />
        ) : (
          <DiscoverFeed
            mode={feedMode}
            keyword={keyword}
            refreshKey={refreshKey}
            onOpen={openFeedItem}
            onOpenWeb={() => openWeb()}
          />
        )
      )}

      {view === 'downloads' && (
        <DownloadPanel
          input={dlInput}
          onInputChange={setDlInput}
          parsing={parsing}
          parseError={parseError}
          onParse={() => void doParse()}
          info={dlInfo}
          page={dlPage}
          onPageChange={setDlPage}
          qn={dlQn}
          onQnChange={setDlQn}
          play={dlPlay}
          playLoading={dlPlayLoading}
          playError={dlPlayError}
          qualityOptions={qualityOptions}
          hasSessdata={hasSessdata}
          needLogin={needLogin}
          downgraded={downgraded}
          ffmpegFound={ffmpeg ? ffmpeg.found : null}
          onStartDownload={startDownload}
          onOpenSettings={onOpenSettings}
          onPlayNow={() => { if (dlInfo) beginPlayer(dlInfo, null); }}
          tasks={tasks}
          parallel={settings.parallel}
          connected={connected}
          onCancel={(id) => void cancel(id)}
          onRetryTask={retry}
          onRemoveTask={(id) => void remove(id)}
          onPushTask={(t) => void pushTask(t)}
          onReveal={(p) => void revealFile(p)}
          onDeleteTaskFile={(p) => void deleteFile(p)}
          localFiles={localFiles}
          localTotal={totalLocalSize}
          onRefreshLocal={() => void refreshLocal()}
          onDeleteLocal={(p) => void deleteFile(p)}
          saveDir={settings.dir}
          onChangeDir={() => void changeDir()}
          deviceDir={settings.deviceDir}
        />
      )}

      {/* 网页版常驻（切走只隐藏），登录态与浏览位置都保留 */}
      <BiliBrowser
        active={view === 'web'}
        target={webTarget}
        onDownload={openInDownload}
        onLogin={handleBiliLogin}
      />

      {/* 轻提示 */}
      {notice && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
          <div className="glass-strong pointer-events-auto flex max-w-[92vw] items-center gap-2 rounded-full px-4 py-2 text-xs text-[#38414f]">
            <span className="grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-[#e6fbf3] text-[#0e9f7a]">
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>
            </span>
            <span className="truncate">{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="ml-1 flex-shrink-0 text-[#9aa2b0] hover:text-[#38414f]">✕</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default VideoDownload;
