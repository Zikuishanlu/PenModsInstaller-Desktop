import React from 'react';

export const NewDirDialog = React.memo(function NewDirDialog({ value, onChange, onSubmit, onCancel }: {
  value: string; onChange: (v: string) => void; onSubmit: () => void; onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-2 bg-white border border-[#e8ebf1] rounded-xl p-3">
      <input value={value} onChange={e => onChange(e.target.value)}
        placeholder="输入目录名称" autoFocus
        className="flex-1 px-3 py-1.5 text-sm border border-[#e8ebf1] rounded-xl outline-none focus:border-[#00a1d6]"
        onKeyDown={e => e.key === 'Enter' && onSubmit()} />
      <button onClick={onSubmit} className="px-4 py-1.5 text-xs bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0]">确定</button>
      <button onClick={onCancel} className="px-3 py-1.5 text-xs text-[#5e6570] hover:bg-[#f0f8fc] rounded-xl">取消</button>
    </div>
  );
});
