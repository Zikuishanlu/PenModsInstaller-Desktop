'use strict';
/**
 * 极简 preload：只暴露只读的环境信息 + 少量明确的能力，渲染进程不需要直接使用 Node。
 *
 * 视频模块（window.penmodsDesktop.bili）全部走 IPC：
 *  - 解析 / 取播放地址 / 下载 / 取消 / 列目录 / 删文件 / 合并 / 分块读盘
 *  - 进度用事件推 `penmods:bili-progress`，这里转成可订阅函数 `onProgress(cb)`
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

contextBridge.exposeInMainWorld('penmodsDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  openExternal: (url) => {
    if (typeof url === 'string' && /^https?:/i.test(url)) {
      ipcRenderer.invoke('penmods:open-external', url);
    }
  },
  bili: {
    info: (p) => invoke('penmods:bili-info', p),
    playurl: (p) => invoke('penmods:bili-playurl', p),
    download: (p) => invoke('penmods:bili-download', p),
    cancel: (p) => invoke('penmods:bili-cancel', p),
    list: (p) => invoke('penmods:bili-list', p),
    delete: (p) => invoke('penmods:bili-delete', p),
    reveal: (p) => invoke('penmods:bili-reveal', p),
    pickDir: () => invoke('penmods:bili-pick-dir'),
    defaultDir: () => invoke('penmods:bili-default-dir'),
    ffmpeg: () => invoke('penmods:bili-ffmpeg'),
    merge: (p) => invoke('penmods:bili-merge', p),
    read: (p) => invoke('penmods:bili-read', p),
    /** 从内嵌 B站 浏览器的会话里取 SESSDATA（在那里登录后就能拿到，不用手动粘贴） */
    sessionCookie: () => invoke('penmods:bili-session-cookie'),
    /** 热门推荐流（发现页） */
    feed: (p) => invoke('penmods:bili-feed', p),
    /** 视频搜索（主进程做 WBI 签名） */
    search: (p) => invoke('penmods:bili-search', p),
    /** 相关推荐 */
    related: (p) => invoke('penmods:bili-related', p),
    /** 热搜词 */
    hotwords: () => invoke('penmods:bili-hotwords'),
    /** 原生播放流：返回回环地址（已代理 CDN 与 Range） */
    stream: (p) => invoke('penmods:bili-stream', p),
    /** 订阅下载进度，返回退订函数 */
    onProgress: (cb) => {
      const handler = (_e, payload) => {
        try { cb(payload); } catch { /* 页面自己的异常别炸 IPC */ }
      };
      ipcRenderer.on('penmods:bili-progress', handler);
      return () => ipcRenderer.removeListener('penmods:bili-progress', handler);
    },
  },
});
