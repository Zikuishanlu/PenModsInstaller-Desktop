/** Electron preload 暴露的桌面能力（浏览器打开时为 undefined） */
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
} from './lib/bilibili';

export {};

declare global {
  interface Window {
    penmodsDesktop?: {
      isDesktop: boolean;
      platform: string;
      versions: { electron: string; chrome: string; node: string };
      openExternal: (url: string) => void;
      /** B站 视频模块（只有桌面端有；网页版没有文件系统权限，不提供） */
      bili?: {
        info: (p: { input: string }) => Promise<BiliVideoInfo & { page?: number }>;
        playurl: (p: { bvid: string; cid: number; qn: BiliQuality; sessdata?: string }) => Promise<BiliPlayInfo>;
        download: (p: {
          taskId: string;
          bvid: string;
          cid: number;
          qn: BiliQuality;
          track?: 'video' | 'audio';
          trackId?: number;
          dir: string;
          fileName?: string;
          sessdata?: string;
        }) => Promise<{ taskId: string; path: string }>;
        cancel: (p: { taskId: string }) => Promise<{ ok: true }>;
        list: (p: { dir: string }) => Promise<BiliLocalItem[]>;
        delete: (p: { path: string }) => Promise<{ ok: true }>;
        reveal: (p: { path: string }) => Promise<void>;
        pickDir: () => Promise<string | null>;
        defaultDir: () => Promise<string>;
        ffmpeg: () => Promise<{ found: boolean; path?: string; version?: string }>;
        merge: (p: { videoPath: string; audioPath: string; outPath: string; taskId?: string }) => Promise<{
          path: string | null;
          merged: boolean;
          reason?: string;
        }>;
        read: (p: { path: string; offset: number; length: number }) => Promise<Uint8Array>;
        /** 内嵌 B站 浏览器的登录态（SESSDATA）；没登录返回空串 */
        sessionCookie: () => Promise<{ sessdata: string; expires: number }>;
        /** 发现流 / 搜索 / 相关推荐 / 热搜词 / 原生播放流 */
        feed: (p: { pn?: number; ps?: number }) => Promise<BiliFeedResult>;
        search: (p: { keyword: string; page?: number }) => Promise<BiliSearchResult>;
        related: (p: { bvid: string }) => Promise<BiliRelatedResult>;
        hotwords: () => Promise<{ items: BiliHotword[] }>;
        stream: (p: { bvid: string; cid: number; qn?: BiliQuality; sessdata?: string }) => Promise<BiliStreamInfo>;
        onProgress: (cb: (e: BiliProgressEvent & { phase: BiliTaskPhase }) => void) => () => void;
      };
    };
  }
}
