import React from 'react';

export const SelectionBar = React.memo(function SelectionBar({ count, onCopy, onDelete, onClear }: {
  count: number; onCopy: () => void; onDelete: () => void; onClear: () => void;
}) {
  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-[#e8f6fb] border border-[#bfe6f5] rounded-xl text-sm">
      <span className="text-[#007fae] font-medium">已选 {count} 项</span>
      {/* 剪贴板一次只装一项，多选时复制按钮点了也只会复制第一个 —— 干脆不显示 */}
      {count === 1 && (
        <button onClick={onCopy} className="ml-2 px-3 py-1 text-xs bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0]">复制</button>
      )}
      <button onClick={onDelete} className="px-3 py-1 text-xs bg-[#e05a5a] text-white rounded-xl hover:bg-[#cf4a4a]">删除</button>
      <button onClick={onClear} className="text-xs text-[#5e6570] hover:text-[#e05a5a]">取消</button>
    </div>
  );
});
