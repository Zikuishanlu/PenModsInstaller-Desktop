import React from 'react';

export const ClipboardBar = React.memo(function ClipboardBar({ action, name, onPaste, onCancel }: {
  action: 'copy' | 'cut'; name: string; onPaste: () => void; onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-2 bg-[#e8f6fb] border border-[#bfe6f5] rounded-xl text-sm">
      <span className="text-[#007fae]">已{action === 'copy' ? '复制' : '剪切'}: {name}</span>
      <button onClick={onPaste} className="ml-auto px-4 py-1 text-xs bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0]">粘贴</button>
      <button onClick={onCancel} className="text-xs text-[#5e6570] hover:text-[#e05a5a]">取消</button>
    </div>
  );
});
