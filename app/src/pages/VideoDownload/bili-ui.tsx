/**
 * 视频模块共用的小图标与品牌标识。
 * 视觉语言：线性图标 + B站 的 TV 轮廓 / 青蓝点缀，整体服从应用的浅色胶囊风格。
 */
import type { ReactNode } from 'react';

type Cls = { className?: string };

export function IconSearch({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.6-3.6" />
    </svg>
  );
}

export function IconPlay({ className = 'h-4 w-4', filled = true }: Cls & { filled?: boolean }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <path d="M8 5.6v12.8c0 .8.9 1.3 1.6.9l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.4c-.7-.5-1.6 0-1.6.8z" />
    </svg>
  );
}

export function IconDownload({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3.5v11" />
      <path d="M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </svg>
  );
}

export function IconGlobe({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3z" />
    </svg>
  );
}

export function IconLink({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 14a4.2 4.2 0 0 0 6 0l3-3a4.24 4.24 0 0 0-6-6l-1.5 1.5" />
      <path d="M14 10a4.2 4.2 0 0 0-6 0l-3 3a4.24 4.24 0 0 0 6 6l1.5-1.5" />
    </svg>
  );
}

export function IconFlame({ className = 'h-3.5 w-3.5' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3c.5 3.2-2.5 4.6-2.5 7.6 0 .8.3 1.5.8 2-.2-1.6.7-2.9 2-3.8 1.7 1.5 3.4 3.2 3.4 5.9A5.7 5.7 0 0 1 12 20.4a5.7 5.7 0 0 1-5.7-5.7c0-3.9 3.2-6 5.7-11.7z" />
    </svg>
  );
}

export function IconEye({ className = 'h-3.5 w-3.5' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1.8 12s3.8-6.8 10.2-6.8S22.2 12 22.2 12s-3.8 6.8-10.2 6.8S1.8 12 1.8 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </svg>
  );
}

export function IconChevronLeft({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

export function IconChevronRight({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18l6-6-6-6" />
    </svg>
  );
}

export function IconExternal({ className = 'h-3.5 w-3.5' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6" />
      <path d="M20 4l-9 9" />
      <path d="M19 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5H10" />
    </svg>
  );
}

export function IconCompass({ className = 'h-3.5 w-3.5' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M15.5 8.5l-2 5-5 2 2-5 5-2z" />
    </svg>
  );
}

export function IconSparkles({ className = 'h-4 w-4' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3l1.8 4.9L18.7 9.7l-4.9 1.8L12 16.4l-1.8-4.9L5.3 9.7l4.9-1.8L12 3z" />
      <path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
    </svg>
  );
}

/** B站 经典小电视轮廓（线性） */
export function IconTv({ className = 'h-5 w-5' }: Cls) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.6" y="7.2" width="18.8" height="12.6" rx="3.6" />
      <path d="M8 3.6l2.9 3.4M16 3.6l-2.9 3.4" />
      <path d="M8.6 12.3v2.6M15.4 12.3v2.6" strokeWidth="2.2" />
    </svg>
  );
}

/** 品牌小电视标（示例蓝青色胶囊底，用于 Hero 与登录提示） */
export function BiliTvMark({ className = 'h-10 w-10', pink = true }: Cls & { pink?: boolean }) {
  return (
    <span
      className={`relative grid flex-shrink-0 place-items-center rounded-[14px] text-white shadow-[0_10px_22px_-10px_rgba(0,161,214,0.8)] ${className}`}
      style={{
        background: pink
          ? 'linear-gradient(140deg, #4dc0e4 0%, #00a1d6 55%, #008fc0 100%)'
          : 'linear-gradient(140deg, #6fd0ee 0%, #19add9 55%, #14b2dd 100%)',
      }}
    >
      <IconTv className="h-[58%] w-[58%]" />
    </span>
  );
}

/** 统一的空/错误状态块 */
export function StateBlock({
  icon,
  title,
  desc,
  children,
}: {
  icon?: ReactNode;
  title: string;
  desc?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      {icon && (
        <div className="mb-3 grid h-12 w-12 place-items-center rounded-full bg-[#eef8fc] text-[#00a1d6]">{icon}</div>
      )}
      <p className="text-sm font-medium text-[#38414f]">{title}</p>
      {desc && <p className="mt-1 max-w-md text-xs leading-relaxed text-[#8a92a0]">{desc}</p>}
      {children && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}

/** 骨架卡片（用于发现流加载中） */
export function FeedSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card overflow-hidden !p-0">
          <div className="skeleton aspect-video w-full" />
          <div className="space-y-2.5 p-3.5">
            <div className="skeleton h-3.5 w-[88%] rounded-md" />
            <div className="skeleton h-3.5 w-[55%] rounded-md" />
            <div className="flex items-center gap-2 pt-0.5">
              <div className="skeleton h-5 w-5 rounded-full" />
              <div className="skeleton h-2.5 w-20 rounded-md" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
