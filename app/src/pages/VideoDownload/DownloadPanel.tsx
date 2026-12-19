import { type ReactNode } from 'react';
import {
  ANONYMOUS_MAX_QN,
  formatDuration,
  qualityLabel,
  type BiliLocalItem,
  type BiliPlayInfo,
  type BiliQuality,
  type BiliTask,
  type BiliVideoInfo,
} from '../../lib/bilibili';
import { formatSize } from '../../lib/penmods';
import {
  IconCheck,
  IconFolder,
  IconRefresh,
  IconTrash,
  IconUpload,
  IconX,
} from '../../components/icons';
import {
  IconDownload,
  IconLink,
  IconPlay,
  IconSparkles,
  StateBlock,
} from './bili-ui';

export interface DownloadPanelProps {
  // 链接解析
  input: string;
  onInputChange: (v: string) => void;
  parsing: boolean;
  parseError: string;
  onParse: () => void;
  // 解析结果
  info: BiliVideoInfo | null;
  page: number;
  onPageChange: (page: number) => void;
  qn: BiliQuality;
  onQnChange: (qn: BiliQuality) => void;
  play: BiliPlayInfo | null;
  playLoading: boolean;
  playError: string;
  qualityOptions: BiliQuality[];
  hasSessdata: boolean;
  needLogin: boolean;
  downgraded: boolean;
  ffmpegFound: boolean | null;
  onStartDownload: () => void;
  onOpenSettings: () => void;
  onPlayNow: () => void;
  // 队列
  tasks: BiliTask[];
  parallel: number;
  connected: boolean;
  onCancel: (taskId: string) => void;
  onRetryTask: (taskId: string) => void;
  onRemoveTask: (taskId: string) => void;
  onPushTask: (task: BiliTask) => void;
  onReveal: (path: string) => void;
  onDeleteTaskFile: (path: string) => void;
  // 本机文件
  localFiles: BiliLocalItem[];
  localTotal: number;
  onRefreshLocal: () => void;
  onDeleteLocal: (path: string) => void;
  // 目录
  saveDir: string;
  onChangeDir: () => void;
  deviceDir: string;
}

const PHASE_META: Record<BiliTask['phase'], { text: string; badge: string }> = {
  queued: { text: '排队中', badge: 'badge-slate' },
  resolving: { text: '解析中…', badge: 'badge-blue' },
  downloading: { text: '下载中', badge: 'badge-blue' },
  merging: { text: '合并音视频…', badge: 'badge-blue' },
  pushing: { text: '推送到笔', badge: 'badge-pink' },
  done: { text: '已完成', badge: 'badge-green' },
  failed: { text: '失败', badge: 'badge-red' },
  cancelled: { text: '已取消', badge: 'badge-amber' },
};

function sizeText(t: BiliTask): string {
  if (!t.total) return t.received ? formatSize(t.received) : '';
  return `${formatSize(t.received)} / ${formatSize(t.total)}`;
}

function TaskIcon({ phase }: { phase: BiliTask['phase'] }) {
  const base = 'grid h-8 w-8 flex-shrink-0 place-items-center rounded-xl';
  if (phase === 'done') {
    return <span className={`${base} bg-[#e6fbf3] text-[#0e9f7a]`}><IconCheck className="h-4 w-4" /></span>;
  }
  if (phase === 'failed') {
    return <span className={`${base} bg-[#fdeeee] text-[#e05a5a]`}><IconX className="h-4 w-4" /></span>;
  }
  if (phase === 'cancelled') {
    return <span className={`${base} bg-[#fff5e2] text-[#d98a1f]`}><IconX className="h-4 w-4" /></span>;
  }
  if (phase === 'pushing') {
    return <span className={`${base} bg-[#e3f5fb] text-[#008fc0]`}><IconUpload className="h-4 w-4" /></span>;
  }
  const busy = phase === 'resolving' || phase === 'downloading' || phase === 'merging';
  return (
    <span className={`${base} bg-[#e8f6fb] text-[#00a1d6]`}>
      {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#00a1d6]/25 border-t-[#00a1d6]" /> : <IconDownload className="h-4 w-4" />}
    </span>
  );
}

function QueueRow({ t, playing, children }: { t: BiliTask; playing: boolean; children: ReactNode }) {
  const meta = PHASE_META[t.phase];
  const busy = t.phase === 'resolving' || t.phase === 'downloading' || t.phase === 'merging' || t.phase === 'pushing';
  const showPct = (t.phase === 'downloading' || t.phase === 'pushing') && t.pct > 0;
  return (
    <div className={`px-4 py-4 transition-colors md:px-5 ${playing ? 'bg-[#f7f8fb]' : ''}`} data-bili-task={t.phase}>
      <div className="flex items-start gap-3">
        <TaskIcon phase={t.phase} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-[#38414f]" title={t.title}>{t.title}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="badge badge-slate">P{t.page}</span>
            <span className="badge badge-blue">{qualityLabel(t.qn)}</span>
            {t.pushed && <span className="badge badge-green"><IconCheck className="h-2.5 w-2.5" />已推到笔</span>}
            {t.phase === 'done' && t.merged === false && <span className="badge badge-amber">未合并 · 缺少 ffmpeg</span>}
          </div>
        </div>
        <span className={`badge ${meta.badge} flex-shrink-0 tabular-nums`}>
          {meta.text}{showPct ? ` ${t.pct}%` : ''}
        </span>
      </div>

      {busy && (
        <div className="mt-3 pl-11">
          <div className="progress-track">
            <div className="progress-bar" style={{ width: `${Math.max(4, t.pct)}%` }} />
          </div>
        </div>
      )}

      {t.error && t.phase !== 'cancelled' && (
        <p className="mt-2 pl-11 text-[11px] leading-relaxed text-[#cf4a4a]">{t.error}</p>
      )}
      {t.phase === 'cancelled' && (
        <p className="mt-2 pl-11 text-[11px] text-[#b77a16]">已取消，可重新下载。</p>
      )}
      {t.phase === 'done' && t.merged === false && (
        <p className="mt-2 pl-11 text-[11px] leading-relaxed text-[#b77a16]">
          已保存视频轨与音频轨，但没有 ffmpeg 合并；安装 ffmpeg 后重新下载即可得到完整 mp4。
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-2 pl-11">
        <span className="text-[10px] tabular-nums text-[#b4bbc7]">{sizeText(t)}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {children}
        </div>
      </div>
    </div>
  );
}

/** 下载管理：链接解析 → 选画质 → 下载队列 → 推送到词典笔 / 本机已下载。 */
export function DownloadPanel(props: DownloadPanelProps) {
  const {
    input, onInputChange, parsing, parseError, onParse, info, page, onPageChange, qn, onQnChange,
    play, playLoading, playError, qualityOptions, hasSessdata, needLogin, downgraded, ffmpegFound,
    onStartDownload, onOpenSettings, onPlayNow, tasks, parallel, connected, onCancel, onRetryTask,
    onRemoveTask, onPushTask, onReveal, onDeleteTaskFile, localFiles, localTotal, onRefreshLocal,
    onDeleteLocal, saveDir, onChangeDir, deviceDir,
  } = props;

  return (
    <div className="space-y-4 rise-in">
      {/* ── 解析链接 ── */}
      <section className="card space-y-3.5">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 flex-shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#d9f1fa] to-white text-[#00a1d6] shadow-sm ring-1 ring-[#e8ebf1]">
            <IconLink className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h3 className="text-[14px] font-semibold text-[#38414f]">解析视频链接</h3>
            <p className="mt-0.5 text-[11px] text-[#8a92a0]">粘贴 BV号、av号、视频链接或 b23.tv 短链，选好画质就能下载到电脑，再推送到词典笔。</p>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9aa2b0]">
              <IconLink className="h-4 w-4" />
            </span>
            <input
              value={input}
              onChange={(e) => onInputChange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') onParse(); }}
              placeholder="BV1xx… / av12345 / https://www.bilibili.com/video/… / b23.tv/…"
              spellCheck={false}
              className="h-11 w-full pl-10 pr-3 font-mono text-xs"
            />
          </div>
          <button type="button" onClick={onParse} disabled={parsing || !input.trim()} className="btn btn-primary h-11 px-5">
            {parsing ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : <IconSparkles className="h-4 w-4" />}
            {parsing ? '解析中…' : '解析'}
          </button>
        </div>

        {parseError && (
          <p className="flex items-start gap-2 rounded-xl border border-[#f6d5d5] bg-[#fdeeee] px-3 py-2 text-[11px] leading-relaxed text-[#cf4a4a]">
            <span className="mt-px">⚠</span>
            <span className="flex-1">{parseError}</span>
          </p>
        )}

        {info && (
          <div className="glass-soft space-y-3.5 rounded-2xl p-3.5">
            <div className="flex gap-3">
              <div className="relative aspect-video w-[148px] flex-shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-[#d9f1fa] to-[#eef8fc] shadow-sm">
                {info.pic ? (
                  <img
                    src={info.pic}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                  />
                ) : (
                  <div className="grid h-full w-full place-items-center text-[#b4bbc7]"><IconPlay className="h-6 w-6" /></div>
                )}
                <span className="absolute bottom-1.5 right-1.5 rounded-md bg-[#1c232e]/65 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white">
                  {formatDuration(info.duration)}
                </span>
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="line-clamp-2 text-[13px] font-medium leading-snug text-[#38414f]" title={info.title}>{info.title}</p>
                <p className="truncate text-[11px] text-[#8a92a0]">{info.ownerName || '未知 UP 主'} · {info.bvid}</p>
                <button type="button" onClick={onPlayNow} className="btn btn-ghost btn-xs mt-1.5">
                  <IconPlay className="h-3 w-3" /> 在线播放
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              {info.pages.length > 1 && (
                <div className="min-w-[8rem] max-w-full">
                  <label className="mb-1 block text-[10px] font-medium tracking-wide text-[#8a92a0]">分P</label>
                  <select
                    value={page}
                    onChange={(e) => onPageChange(Number(e.target.value))}
                    className="max-w-[15rem] px-3 py-2 text-xs"
                  >
                    {info.pages.map((p) => (
                      <option key={p.page} value={p.page}>P{p.page} {p.part}（{formatDuration(p.duration)}）</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-[10px] font-medium tracking-wide text-[#8a92a0]">画质</label>
                <select
                  value={qn}
                  onChange={(e) => onQnChange(Number(e.target.value) as BiliQuality)}
                  className="px-3 py-2 text-xs"
                >
                  {qualityOptions.map((q) => {
                    const locked = q > ANONYMOUS_MAX_QN && !hasSessdata;
                    return (
                      <option key={q} value={q} disabled={locked}>
                        {qualityLabel(q)}{locked ? '（需登录）' : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="min-w-[9rem] flex-1 pb-1">
                <p className="text-[11px] leading-relaxed text-[#5e6570]">
                  {playLoading
                    ? '正在估算体积…'
                    : play
                      ? `约 ${formatSize(play.size)}${play.mode === 'dash' ? ' · 音视频分离，需 ffmpeg 合并' : ' · 单个 mp4，含声音'}`
                      : '解析后显示预计大小'}
                </p>
              </div>

              <button type="button" onClick={onStartDownload} className="btn btn-bili h-[38px] px-4">
                <IconDownload className="h-4 w-4" />
                下载 {qualityLabel(qn)}
              </button>
            </div>

            {needLogin && (
              <p className="flex items-start gap-2 rounded-xl border border-[#f6e0b8] bg-[#fff5e2] px-3 py-2 text-[11px] leading-relaxed text-[#b77a16]">
                <span className="badge badge-amber mt-px flex-shrink-0">1080P</span>
                <span className="flex-1">
                  1080P 需要登录：{hasSessdata ? '已保存 SESSDATA，但还没被识别' : '去「设置 → 视频」填写 SESSDATA，或在网页版里登录 B站 自动同步'}。
                </span>
                <button type="button" onClick={onOpenSettings} className="flex-shrink-0 font-medium underline underline-offset-2 hover:text-[#8f5f12]">打开设置</button>
              </p>
            )}
            {!needLogin && !hasSessdata && qn <= ANONYMOUS_MAX_QN && (
              <p className="text-[10px] leading-relaxed text-[#9aa2b0]">
                匿名下载最高 720P。需要 1080P？在
                <button type="button" onClick={onOpenSettings} className="mx-0.5 font-medium text-[#00a1d6] hover:underline">设置 → 视频</button>
                填写 SESSDATA，或在「网页版」里登录 B站 自动同步。
              </p>
            )}
            {downgraded && play && (
              <p className="text-[11px] text-[#b77a16]">当前账号只能拿到 {qualityLabel(play.quality)}，选 {qualityLabel(qn)} 需要登录。</p>
            )}
            {playError && <p className="text-[11px] text-[#cf4a4a]">{playError}</p>}
            {ffmpegFound === false && (
              <p className="text-[10px] leading-relaxed text-[#9aa2b0]">
                本机没有检测到 ffmpeg：1080P 会把视频、音频分别保存为两个文件而不合并（可在设置页重新检测）。
              </p>
            )}
          </div>
        )}
      </section>

      {/* ── 下载队列 ── */}
      {tasks.length > 0 && (
        <section className="card overflow-hidden !p-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-[#eef0f5] px-4 py-3 md:px-5">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#e8f6fb] text-[#00a1d6]">
              <IconDownload className="h-3.5 w-3.5" />
            </span>
            <h3 className="text-[13px] font-semibold text-[#38414f]">下载队列</h3>
            <span className="badge badge-blue">{tasks.length} 个任务</span>
            <span className="ml-auto text-[11px] text-[#8a92a0]">同时下载 {parallel} 个 · 切换页面不会中断</span>
          </div>
          <div className="divide-y divide-[#eef0f5]">
            {tasks.map((t) => {
              const doneOk = t.phase === 'done' && !!t.localPath;
              return (
                <QueueRow key={t.taskId} t={t} playing={t.phase === 'downloading' || t.phase === 'resolving' || t.phase === 'merging'}>
                  {(t.phase === 'resolving' || t.phase === 'downloading' || t.phase === 'merging') && (
                    <button type="button" onClick={() => onCancel(t.taskId)} className="btn btn-ghost btn-xs">取消</button>
                  )}
                  {(t.phase === 'failed' || t.phase === 'cancelled') && (
                    <>
                      <button type="button" onClick={() => onRetryTask(t.taskId)} className="btn btn-soft btn-xs"><IconRefresh className="h-3 w-3" />重试</button>
                      <button type="button" onClick={() => onRemoveTask(t.taskId)} className="btn btn-ghost btn-xs">移除</button>
                    </>
                  )}
                  {t.phase === 'queued' && (
                    <button type="button" onClick={() => onRemoveTask(t.taskId)} className="btn btn-ghost btn-xs">移除</button>
                  )}
                  {doneOk && (
                    <>
                      <button
                        type="button"
                        onClick={() => onPushTask(t)}
                        disabled={!connected || t.merged === false}
                        title={!connected ? '先连接设备再推送' : t.merged === false ? '未合并的轨道不能推送' : '推送到词典笔'}
                        className="btn btn-primary btn-xs"
                      >
                        {connected ? (t.pushed ? '再推一次' : '推送到笔') : '未连接设备'}
                      </button>
                      <button type="button" onClick={() => onReveal(t.localPath!)} className="btn btn-ghost btn-xs">打开位置</button>
                      <button type="button" onClick={() => t.localPath && onDeleteTaskFile(t.localPath)} className="btn btn-danger btn-xs">删除</button>
                    </>
                  )}
                </QueueRow>
              );
            })}
          </div>
        </section>
      )}

      {/* ── 本机已下载 ── */}
      <section className="card overflow-hidden !p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#eef0f5] px-4 py-3 md:px-5">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#e8f6fb] text-[#00a1d6]">
            <IconFolder className="h-3.5 w-3.5" />
          </span>
          <h3 className="text-[13px] font-semibold text-[#38414f]">本机已下载</h3>
          <span className="badge badge-slate">{localFiles.length} 个 · {formatSize(localTotal)}</span>
          <div className="ml-auto flex items-center gap-1.5">
            <button type="button" onClick={onRefreshLocal} className="btn btn-ghost btn-xs">
              <IconRefresh className="h-3 w-3" /> 刷新
            </button>
            <button type="button" onClick={onChangeDir} className="btn btn-ghost btn-xs">更改目录</button>
          </div>
        </div>

        {localFiles.length === 0 ? (
          <StateBlock
            icon={<IconDownload className="h-5 w-5" />}
            title="还没有下载的视频"
            desc="解析上面的链接，或从发现页挑一个视频，下载完成后会出现在这里，也可以一键推到词典笔。"
          />
        ) : (
          <div className="max-h-[340px] divide-y divide-[#eef0f5] overflow-auto">
            {localFiles.map((f) => (
              <div key={f.path} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-[#f8f9fb] md:px-5">
                <span className="grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg bg-white text-[#00a1d6] ring-1 ring-[#e8ebf1]">
                  <IconPlay className="h-3.5 w-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-[#38414f]" title={f.name}>{f.name}</span>
                <span className="flex-shrink-0 text-[10px] tabular-nums text-[#8a92a0]">{formatSize(f.size)}</span>
                <button type="button" onClick={() => onReveal(f.path)} className="btn btn-ghost btn-xs flex-shrink-0">位置</button>
                <button type="button" onClick={() => onDeleteLocal(f.path)} className="btn btn-danger btn-xs flex-shrink-0" title="删除本机文件">
                  <IconTrash className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-[#eef0f5] bg-[#f8f9fb] px-4 py-3 text-[10px] text-[#8a92a0] md:px-5">
          <span className="flex items-center gap-1.5">
            <span className="font-medium text-[#5e6570]">保存到本机</span>
            <code className="max-w-[22rem] truncate rounded-lg bg-white px-2 py-0.5 font-mono text-[#4c5563]" title={saveDir}>
              {saveDir || '尚未设置'}
            </code>
          </span>
          <span className="text-white/80">·</span>
          <span className="flex items-center gap-1.5">
            <span className="font-medium text-[#5e6570]">推送到笔</span>
            <code className="rounded-lg bg-white px-2 py-0.5 font-mono text-[#4c5563]">{deviceDir}</code>
          </span>
        </div>
      </section>
    </div>
  );
}
