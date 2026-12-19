import type { ReactNode } from 'react';

/**
 * 「未连接设备」占位卡片：各功能页共用同一套白色胶囊空状态，避免每个页面各画各的白框。
 */
export function ConnectPrompt({
  icon,
  title,
  desc,
}: {
  icon?: ReactNode;
  title: ReactNode;
  desc?: ReactNode;
}) {
  return (
    <div className="card rise-in">
      <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
        <div className="mb-4 grid h-14 w-14 place-items-center rounded-full bg-[#eef8fc] text-[#00a1d6] ring-1 ring-[#d9f0f9]">
          {icon ?? (
            <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <rect x="7" y="2.5" width="10" height="6" rx="1.6" />
              <line x1="12" y1="8.5" x2="12" y2="14" />
              <path d="M16 14H8a1 1 0 0 0-1 1v3a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1z" />
              <circle cx="12" cy="20" r="1" />
            </svg>
          )}
        </div>
        <p className="text-sm font-medium text-[#38414f]">{title}</p>
        {desc && <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#8a92a0]">{desc}</p>}
      </div>
    </div>
  );
}

export default ConnectPrompt;
