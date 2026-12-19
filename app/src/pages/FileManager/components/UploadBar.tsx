import React from 'react';

export const UploadBar = React.memo(function UploadBar({ name, size, onCancel, onConfirm, progress }: {
  name: string; size: number; onCancel: () => void; onConfirm: () => Promise<void>; progress?: number | null;
}) {
  const isUploading = progress !== undefined && progress !== null;
  return (
    <div className={`px-4 py-3 border rounded-xl text-sm ${isUploading ? 'bg-[#e8f6fb] border-[#bfe6f5]' : 'bg-[#fff5e2] border-[#f6e0b8]'}`}>
      <div className="flex items-center gap-3">
        <span className="text-[#92400e] truncate flex-1">
          {isUploading ? '⏳ 上传中: ' : '上传: '}<strong>{name}</strong> ({(size / 1024).toFixed(0)}KB)
        </span>
        {isUploading ? (
          <span className="text-xs text-[#00a1d6] font-mono">{progress}%</span>
        ) : (
          <>
            <button onClick={onCancel} className="text-[#5e6570] hover:text-[#e05a5a]">✕</button>
            <button onClick={onConfirm} className="px-4 py-1 text-xs bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0]">确认上传</button>
          </>
        )}
      </div>
      {isUploading && (
        <div className="mt-2 progress-track">
          <div className="progress-bar" style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
});
