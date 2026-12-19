import React from 'react';
import { formatSize } from '../utils';

export const StatusBar = React.memo(function StatusBar({ path, totalItems, totalSize, selectedCount, filterActive, filteredCount }: {
  path: string; totalItems: number; totalSize: number; selectedCount: number; filterActive: boolean; filteredCount: number;
}) {
  return (
    <div className="flex items-center justify-between px-4 py-1.5 bg-white border border-[#e8ebf1] rounded-xl text-[10px] text-[#8a92a0]">
      <div className="flex items-center gap-3">
        <span>共 {totalItems} 项</span>
        <span>合计 {formatSize(totalSize)}</span>
        {filterActive && <span>筛选结果 {filteredCount} 项</span>}
      </div>
      <div className="flex items-center gap-2">
        {selectedCount > 0 && <span className="text-[#00a1d6] font-medium">已选 {selectedCount} 项</span>}
        <span className="font-mono truncate max-w-[200px]" title={path}>{path}</span>
      </div>
    </div>
  );
});
