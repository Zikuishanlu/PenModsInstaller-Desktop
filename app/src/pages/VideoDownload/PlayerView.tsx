import { useEffect, useMemo, useRef } from 'react';
import {
  formatCount,
  formatDate,
  formatDuration,
  isBiliQuality,
  playQualityLabel,
  PLAY_MAX_QN,
  QUALITY_ORDER,
  type BiliFeedItem,
  type BiliQuality,
  type BiliStreamInfo,
  type BiliVideoInfo,
} from '../../lib/bilibili';
import { IconRefresh } from '../../components/icons';
import {
  IconChevronLeft,
  IconDownload,
  IconExternal,
  IconGlobe,
  IconPlay,
  IconSearch,
  StateBlock,
} from './bili-ui';

export interface PlayerViewProps {
  info: BiliVideoInfo;
  meta: { play: number; pubdate: number } | null;
  page: number;
  onPageChange: (page: number) => void;
  stream: BiliStreamInfo | null;
  loading: boolean;
  error: string;
  qn: BiliQuality;
  onQnChange: (qn: BiliQuality) => void;
  onRetry: () => void;
  /** <video> 自身报错（CDN 拒绝 / 解码失败）：只展示兜底，不自动重试，避免死循环 */
  onPlaybackError: (message: string) => void;
  onBack: () => void;
  onDownload: () => void;
  onOpenWeb: () => void;
  related: BiliFeedItem[];
  relatedLoading: boolean;
  onOpenRelated: (item: BiliFeedItem) => void;
  downloadingHint?: string;
  onOpenExternal: () => void;
}

const FALLBACK_PLAYABLE: BiliQuality[] = [64, 32, 16];

/**
 * 原生播放器视图：
 * - 顶部是应用自己的白色胶囊顶栏（返回 / 标题 / 网页打开 / 下载）
 * - 播放区用 <video> 直接播放主进程代理的回环流（720P 以内无需登录）
 * - 下方是分P、清晰度和相关推荐，保持「看完一个接着看下一个」的浏览体验
 */
export function PlayerView(props: PlayerViewProps) {
  const {
    info, meta, page, onPageChange, stream, loading, error, qn, onQnChange,
    onRetry, onPlaybackError, onBack, onDownload, onOpenWeb, related, relatedLoading, onOpenRelated,
    downloadingHint, onOpenExternal,
  } = props;
  const videoRef = useRef<HTMLVideoElement>(null);

  // 切清晰度 / 切分P 时重新拿流：先暂停旧画面，避免控制条状态错乱
  const streamUrl = stream?.playable ? stream.url : '';
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !streamUrl) return;
    try { v.load(); } catch { /* 某些环境下 load 可能抛错，忽略 */ }
  }, [streamUrl]);

  const playableQualities = useMemo(() => {
    const accept = stream?.accept?.length ? stream.accept.filter(isBiliQuality) : FALLBACK_PLAYABLE;
    const list = [...new Set(accept.filter((q) => q <= PLAY_MAX_QN))];
    // 按「高清 → 流畅」排序，符合 B站 清晰度选择的直觉
    list.sort((a, b) => QUALITY_ORDER.indexOf(a) - QUALITY_ORDER.indexOf(b));
    return list.length ? list : FALLBACK_PLAYABLE;
  }, [stream]);

  const currentPage = info.pages.find((p) => p.page === page) || info.pages[0];
  const metaLine = [
    info.ownerName || '未知 UP 主',
    meta?.play ? `${formatCount(meta.play)} 播放` : '',
    meta?.pubdate ? formatDate(meta.pubdate) : '',
  ].filter(Boolean).join(' · ');

  return (
    <div className="space-y-4 rise-in">
      <section className="card overflow-hidden !p-0">
        {/* 顶栏 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#eef0f5] px-3.5 py-3 md:px-4">
          <button type="button" onClick={onBack} className="btn btn-ghost btn-sm flex-shrink-0">
            <IconChevronLeft className="h-3.5 w-3.5" />
            返回
          </button>
          <div className="min-w-0 flex-1 basis-48">
            <h3 className="truncate text-[13px] font-semibold text-[#38414f]" title={info.title}>{info.title}</h3>
            <p className="truncate text-[11px] text-[#8a92a0]">{metaLine}</p>
          </div>
          <div className="ml-auto flex flex-shrink-0 items-center gap-1.5">
            <button type="button" onClick={onOpenExternal} className="btn btn-ghost btn-xs" title="在系统浏览器中打开 B站 页面">
              <IconExternal className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">浏览器</span>
            </button>
            <button type="button" onClick={onOpenWeb} className="btn btn-ghost btn-xs" title="切到网页版播放（支持登录与弹幕）">
              <IconGlobe className="h-3.5 w-3.5" />
              网页播放
            </button>
            <button type="button" onClick={onDownload} className="btn btn-bili btn-xs">
              <IconDownload className="h-3.5 w-3.5" />
              下载
            </button>
          </div>
        </div>

        {/* 播放舞台 */}
        <div className="relative aspect-video w-full overflow-hidden bg-[#171d26]">
          {streamUrl && !loading && !error && (
            <video
              ref={videoRef}
              className="h-full w-full bg-black"
              src={streamUrl}
              poster={info.pic || undefined}
              controls
              autoPlay
              playsInline
              preload="metadata"
              onError={() => {
                // 媒体元素自身报错（CDN 拒绝 / 编码不支持）：只交给外层显示兜底，不自动重拉
                onPlaybackError('视频加载失败，可能是 CDN 限制了播放。可以重试、换网页版播放，或直接下载。');
              }}
            />
          )}

          {/* 加载遮罩 */}
          {loading && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-[#1c232e] to-[#38414f] text-white">
              {info.pic && (
                <img src={info.pic} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover opacity-20 blur-sm" />
              )}
              <span className="relative h-9 w-9 animate-spin rounded-full border-[3px] border-white/25 border-t-white" />
              <span className="relative text-xs text-white/85">正在准备播放…</span>
            </div>
          )}

          {/* 错误 / 不可播遮罩 */}
          {!loading && (error || (stream && !stream.playable)) && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#1c232e] to-[#283240] px-6 text-center text-white">
              {info.pic && (
                <img src={info.pic} alt="" referrerPolicy="no-referrer" className="absolute inset-0 h-full w-full object-cover opacity-15 blur-sm" />
              )}
              <span className="relative grid h-12 w-12 place-items-center rounded-2xl bg-white/12 text-white/90 ring-1 ring-white/20">
                <IconPlay className="h-5 w-5" />
              </span>
              <p className="relative text-sm font-medium">{error ? '在线播放没能启动' : '这个视频暂不支持直接播放'}</p>
              <p className="relative max-w-md text-xs leading-relaxed text-white/70">
                {error || 'B站 把这个视频切成了多段传输，内置播放器只能播放单段视频。可以切到网页版播放，或直接下载到本地。'}
              </p>
              <div className="relative mt-2 flex flex-wrap items-center justify-center gap-2">
                <button type="button" onClick={onRetry} className="btn btn-sm border border-white/25 bg-white/12 text-white hover:bg-white/20">
                  <IconRefresh className="h-3.5 w-3.5" /> 重试
                </button>
                <button type="button" onClick={onOpenWeb} className="btn btn-bili btn-sm">
                  <IconGlobe className="h-3.5 w-3.5" /> 用网页版播放
                </button>
                <button type="button" onClick={onDownload} className="btn btn-sm border border-white/25 bg-white/12 text-white hover:bg-white/20">
                  <IconDownload className="h-3.5 w-3.5" /> 下载到本地
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 分P / 清晰度 / 下载提示 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3">
          {info.pages.length > 1 && (
            <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto scrollbar-none">
              <span className="flex-shrink-0 text-[11px] text-[#8a92a0]">分P</span>
              {info.pages.map((p) => (
                <button
                  key={p.page}
                  type="button"
                  onClick={() => onPageChange(p.page)}
                  title={`P${p.page} ${p.part}`}
                  className={`chip flex-shrink-0 ${p.page === page ? 'active' : ''}`}
                >
                  P{p.page}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[#8a92a0]">清晰度</span>
            {playableQualities.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => onQnChange(q)}
                className={`chip ${q === qn ? 'active' : ''}`}
              >
                {playQualityLabel(q)}
              </button>
            ))}
            <span className="text-[10px] text-[#b4bbc7]">内置播放器最高 720P，1080P 可下载观看</span>
          </div>

          <button type="button" onClick={onDownload} className="btn btn-soft btn-sm ml-auto">
            <IconDownload className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{downloadingHint || '下载到电脑 / 推送词典笔'}</span>
            <span className="sm:hidden">下载</span>
          </button>
        </div>
      </section>

      {/* 接下来看什么 */}
      <section className="space-y-3">
        <div className="flex items-center gap-2 px-1">
          <span className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-[#9adcf2] to-[#00a1d6] text-white shadow-[0_4px_10px_-5px_rgba(0,161,214,0.9)]">
            <IconPlay className="h-3 w-3" />
          </span>
          <h3 className="text-[14px] font-semibold text-[#38414f]">接下来</h3>
          <span className="badge badge-blue">相关推荐</span>
          {currentPage && info.pages.length > 1 && (
            <span className="ml-auto truncate text-[11px] text-[#8a92a0]">P{currentPage.page} · {currentPage.part || '正片'}</span>
          )}
        </div>

        {relatedLoading && related.length === 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="card flex gap-3 !p-3">
                <div className="skeleton aspect-video w-[132px] flex-shrink-0 rounded-xl" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="skeleton h-3 w-[92%] rounded-md" />
                  <div className="skeleton h-3 w-[64%] rounded-md" />
                  <div className="skeleton h-2.5 w-[40%] rounded-md" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!relatedLoading && related.length === 0 && (
          <div className="card">
            <StateBlock icon={<IconSearch className="h-5 w-5" />} title="暂无相关推荐" desc="回到发现页看看其他热门视频吧。" />
          </div>
        )}

        {related.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {related.slice(0, 10).map((item) => (
              <button
                key={item.bvid}
                type="button"
                onClick={() => onOpenRelated(item)}
                className="card group flex gap-3 overflow-hidden !p-3 text-left hover-lift focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00a1d6]/50"
              >
                <div className="relative aspect-video w-[132px] flex-shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-[#d9f1fa] to-[#eef8fc]">
                  {item.pic && (
                    <img
                      src={item.pic}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                    />
                  )}
                  <span className="absolute bottom-1.5 right-1.5 rounded-md bg-[#1c232e]/65 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white">
                    {formatDuration(item.duration)}
                  </span>
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
                  <h4 className="line-clamp-2 text-[12px] font-medium leading-snug text-[#38414f] transition-colors group-hover:text-[#008fc0]">
                    {item.title}
                  </h4>
                  <p className="truncate text-[11px] text-[#8a92a0]">{item.ownerName || '未知 UP 主'}</p>
                  <p className="text-[10px] text-[#b4bbc7]">{formatCount(item.play)} 播放</p>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
