/**
 * 桌面端能力薄封装。
 *
 * 视频模块只在 Electron 里可用（主进程要写文件系统、注入 Referer）；纯网页打开时
 * `window.penmodsDesktop.bili` 不存在，页面应给出「请用桌面端」的提示而不是崩掉。
 */
import type {
  BiliFeedItem,
  BiliFeedResult,
  BiliHotword,
  BiliLocalItem,
  BiliPlayInfo,
  BiliProgressEvent,
  BiliQuality,
  BiliRelatedResult,
  BiliSearchResult,
  BiliStreamInfo,
  BiliTaskPhase,
  BiliVideoInfo,
} from './bilibili';

export type BiliBridge = NonNullable<NonNullable<Window['penmodsDesktop']>['bili']>;

export function getBiliBridge(): BiliBridge | null {
  return typeof window !== 'undefined' ? window.penmodsDesktop?.bili ?? null : null;
}

export function isBiliAvailable(): boolean {
  return !!getBiliBridge();
}

export function requireBili(): BiliBridge {
  const b = getBiliBridge();
  if (!b) throw new Error('视频下载需要在桌面端使用（网页版没有文件系统权限）');
  return b;
}

export type {
  BiliFeedItem, BiliFeedResult, BiliHotword, BiliLocalItem, BiliPlayInfo, BiliProgressEvent,
  BiliQuality, BiliRelatedResult, BiliSearchResult, BiliStreamInfo, BiliTaskPhase, BiliVideoInfo,
};
