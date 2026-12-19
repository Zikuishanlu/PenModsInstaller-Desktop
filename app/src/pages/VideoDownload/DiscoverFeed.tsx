import { useCallback, useEffect, useRef, useState } from 'react';
import {
  describeBiliError,
  formatCount,
  formatDuration,
  type BiliFeedItem,
} from '../../lib/bilibili';
import { requireBili } from '../../lib/bili-client';
import { IconRefresh } from '../../components/icons';
import { FeedSkeleton, IconEye, IconPlay, IconSearch, StateBlock } from './bili-ui';

export interface DiscoverFeedProps {
  mode: 'hot' | 'search';
  keyword: string;
  /** 变化时重新拉第一页（例如外部点了「换一批」） */
  refreshKey: number;
  onOpen: (item: BiliFeedItem) => void;
  onOpenWeb: () => void;
}

/**
 * 发现流：热门推荐 / 搜索结果共用的卡片网格。
 * 数据来自主进程 `bili.feed` / `bili.search`（WBI 签名在 main 进程完成，避免 CORS 与密钥暴露）。
 */
export function DiscoverFeed({ mode, keyword, refreshKey, onOpen, onOpenWeb }: DiscoverFeedProps) {
  const [items, setItems] = useState<BiliFeedItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const seqRef = useRef(0);

  const loadPage = useCallback(async (targetPage: number, append: boolean) => {
    const seq = ++seqRef.current;
    if (append) setLoadingMore(true);
    else {
      setLoading(true);
      setError('');
    }
    try {
      const bili = requireBili();
      const res = mode === 'hot'
        ? await bili.feed({ pn: targetPage, ps: 18 })
        : await bili.search({ keyword, page: targetPage });
      if (seqRef.current !== seq) return;
      const list = Array.isArray(res?.items) ? res.items : [];
      setItems((prev) => {
        if (!append) return list;
        const seen = new Set(prev.map((x) => x.bvid));
        return [...prev, ...list.filter((x) => !seen.has(x.bvid))];
      });
      setPage(targetPage);
      setHasMore(!!res?.hasMore && list.length > 0);
      setError('');
    } catch (e) {
      if (seqRef.current !== seq) return;
      if (!append) setItems([]);
      setError(describeBiliError(e));
    } finally {
      if (seqRef.current === seq) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [mode, keyword]);

  useEffect(() => {
    setItems([]);
    setPage(1);
    setHasMore(false);
    void loadPage(1, false);
    // refreshKey 用来强制刷新；mode / keyword 变化时重新拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, keyword, refreshKey]);

  const title = mode === 'search' ? (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <IconSearch className="h-4 w-4 text-[#00a1d6]" />
      <h3 className="text-[14px] font-semibold text-[#38414f]">搜索结果</h3>
      <span className="badge badge-blue max-w-[16rem] truncate">“{keyword}”</span>
      {!loading && !error && <span className="text-[11px] text-[#8a92a0]">找到 {items.length}{hasMore ? '+' : ''} 个视频</span>}
    </div>
  ) : (
    <div className="flex min-w-0 items-center gap-2">
      <span className="grid h-6 w-6 place-items-center rounded-lg bg-gradient-to-br from-[#4dc0e4] to-[#00a1d6] text-white shadow-[0_4px_10px_-5px_rgba(0,161,214,0.9)]">
        <IconPlay className="h-3 w-3" />
      </span>
      <h3 className="text-[14px] font-semibold text-[#38414f]">热门推荐</h3>
      <span className="badge badge-pink">B站 热门</span>
      <span className="hidden text-[11px] text-[#8a92a0] sm:inline">点开即可在线播放，或下载装进词典笔</span>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 px-1">
        {title}
        <button
          type="button"
          onClick={() => { setItems([]); void loadPage(1, false); }}
          disabled={loading}
          className="btn btn-ghost btn-xs ml-auto"
          title="刷新"
        >
          <IconRefresh className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {loading && items.length === 0 && <FeedSkeleton count={6} />}

      {!loading && error && (
        <div className="card">
          <StateBlock
            icon={<IconSearch className="h-5 w-5" />}
            title={mode === 'search' ? '搜索失败了' : '暂时没能取到热门视频'}
            desc={error}
          >
            <button type="button" onClick={() => void loadPage(1, false)} className="btn btn-primary btn-sm">重试</button>
            <button type="button" onClick={onOpenWeb} className="btn btn-ghost btn-sm">用网页版浏览</button>
          </StateBlock>
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="card">
          <StateBlock
            icon={<IconSearch className="h-5 w-5" />}
            title={mode === 'search' ? '没有找到相关视频' : '暂时没有热门视频'}
            desc={mode === 'search' ? '换个关键词试试，或直接粘贴 BV号 / 视频链接。' : '稍后再试，或者切到网页版逛逛。'}
          >
            <button type="button" onClick={onOpenWeb} className="btn btn-ghost btn-sm">打开网页版</button>
          </StateBlock>
        </div>
      )}

      {items.length > 0 && (
        <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item, idx) => (
            <VideoCard key={item.bvid} item={item} index={idx} onOpen={onOpen} />
          ))}
        </div>
      )}

      {items.length > 0 && (
        <div className="flex justify-center pt-1">
          {hasMore ? (
            <button
              type="button"
              onClick={() => void loadPage(page + 1, true)}
              disabled={loadingMore}
              className="btn btn-ghost btn-sm min-w-[140px]"
            >
              {loadingMore ? '正在加载…' : '加载更多'}
            </button>
          ) : (
            <span className="text-[11px] text-[#b4bbc7]">— 已经到底啦 —</span>
          )}
        </div>
      )}
    </div>
  );
}

function VideoCard({ item, index, onOpen }: { item: BiliFeedItem; index: number; onOpen: (item: BiliFeedItem) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      style={{ animationDelay: `${Math.min(index, 8) * 40}ms` }}
      className="card group rise-in block overflow-hidden !p-0 text-left hover-lift focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00a1d6]/50"
    >
      <div className="relative aspect-video w-full overflow-hidden bg-gradient-to-br from-[#d9f1fa] to-[#eef8fc]">
        {item.pic ? (
          <img
            src={item.pic}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.06]"
            onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
          />
        ) : (
          <div className="grid h-full w-full place-items-center text-[#b4bbc7]">
            <IconPlay className="h-8 w-8" />
          </div>
        )}
        {/* 底部渐变：放播放量 / 时长 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#1c232e]/75 via-[#1c232e]/25 to-transparent" />
        {item.reason && (
          <span className="absolute left-2.5 top-2.5 rounded-full bg-gradient-to-r from-[#2bb8e2] to-[#00a1d6] px-2.5 py-1 text-[10px] font-medium text-white shadow-[0_6px_14px_-6px_rgba(0,161,214,0.9)]">
            {item.reason}
          </span>
        )}
        <span className="absolute bottom-2 left-2.5 flex items-center gap-1 text-[11px] font-medium text-white/95">
          <IconEye className="h-3.5 w-3.5" />
          {formatCount(item.play)}
        </span>
        <span className="absolute bottom-2 right-2.5 rounded-md bg-[#1c232e]/65 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white backdrop-blur-sm">
          {formatDuration(item.duration)}
        </span>
        {/* 悬浮播放键 */}
        <span className="pointer-events-none absolute inset-0 grid place-items-center opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          <span className="grid h-11 w-11 place-items-center rounded-full border border-[#eef0f5] bg-white/25 text-white shadow-lg backdrop-blur-md transition-transform duration-300 group-hover:scale-100 scale-90">
            <IconPlay className="ml-0.5 h-[18px] w-[18px]" />
          </span>
        </span>
      </div>
      <div className="space-y-2 px-3.5 pb-3.5 pt-3">
        <h3 className="line-clamp-2 min-h-[2.45em] text-[13px] font-medium leading-snug text-[#38414f] transition-colors group-hover:text-[#008fc0]" title={item.title}>
          {item.title}
        </h3>
        <div className="flex items-center gap-1.5 text-[11px] text-[#8a92a0]">
          <span className="grid h-5 w-5 flex-shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#9adcf2] to-[#33b6e0] text-[9px] font-bold text-white">
            {item.ownerName ? item.ownerName.slice(0, 1) : 'U'}
          </span>
          <span className="truncate">{item.ownerName || '未知 UP 主'}</span>
          {item.duration > 0 && <span className="ml-auto flex-shrink-0 tabular-nums text-[#b4bbc7]">{formatCount(item.danmaku)} 弹幕</span>}
        </div>
      </div>
    </button>
  );
}
