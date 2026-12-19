import { useCallback, useEffect, useRef, useState } from 'react';
import { parseBiliInput } from '../lib/bilibili';
import { getBiliBridge, isBiliAvailable } from '../lib/bili-client';
import { IconRefresh } from './icons';
import { IconDownload, IconExternal, IconTv, StateBlock } from '../pages/VideoDownload/bili-ui';

/**
 * 内嵌 B站 网页版（整合进应用内的「网页版」页签）。
 *
 * 为什么要保留一个 webview：B站 的登录（扫码 / 密码）、弹幕、评论、动态都在站内页面里，
 * 登录后的 SESSDATA 会落在分区 `persist:bili`，主进程读出来给 1080P 下载与原生播放器复用。
 *
 * 实现约束：
 * - 命令式创建 `<webview>`（JSX 里拿不到 loadURL/goBack 等方法，TS 也不认识该标签）。
 * - 站内新窗口留在 webview 里（主进程 `web-contents-created` 拦截），站外链接交给系统浏览器。
 * - 即使切到「发现 / 下载」页签，组件也保持挂载（只是隐藏），网页状态与登录态不会丢。
 * - 网页版（非 Electron）没有 webview，退回说明 + 在系统浏览器里打开。
 */

const HOME = 'https://www.bilibili.com/';
const PARTITION = 'persist:bili';

type WebviewEl = HTMLElement & {
  loadURL: (url: string) => void;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  getURL: () => string;
};

export interface BiliBrowserProps {
  /** 是否处于「网页版」页签（false 时隐藏但保持挂载） */
  active: boolean;
  /** 外部要求打开某个地址（播放器的「网页播放」/ 下载页的「网页打开」），nonce 变化触发导航 */
  target?: { url: string; nonce: number };
  /** 用户在页面里点「下载这个视频」时把当前链接交给下载流程 */
  onDownload: (url: string) => void;
  /** 拿到（或丢了）登录态时回调；sessdata 为空串表示未登录 */
  onLogin: (sessdata: string) => void;
}

export function BiliBrowser({ active, target, onDownload, onLogin }: BiliBrowserProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<WebviewEl | null>(null);
  const [ready, setReady] = useState(false);
  const [url, setUrl] = useState(HOME);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [nav, setNav] = useState({ back: false, forward: false });
  const [loggedIn, setLoggedIn] = useState(false);
  const [failed, setFailed] = useState('');

  const desktop = isBiliAvailable();

  /** 把 webview 里的登录态同步出来（登录/退出都靠它刷新） */
  const syncLogin = useCallback(async () => {
    const bridge = getBiliBridge();
    if (!bridge?.sessionCookie) return;
    try {
      const r = await bridge.sessionCookie();
      const value = r?.sessdata || '';
      setLoggedIn(!!value);
      onLogin(value);
    } catch {
      /* 读不到就当未登录，不要打断浏览 */
    }
  }, [onLogin]);

  const refreshNav = useCallback(() => {
    const el = viewRef.current;
    if (!el) return;
    try {
      setNav({ back: el.canGoBack(), forward: el.canGoForward() });
    } catch {
      /* 还没 dom-ready */
    }
  }, []);

  useEffect(() => {
    if (!desktop) return;
    const host = hostRef.current;
    if (!host) return;

    const el = document.createElement('webview') as unknown as WebviewEl;
    el.setAttribute('src', HOME);
    el.setAttribute('partition', PARTITION);
    // 站内 window.open 由主进程接住（见 main.cjs 的 web-contents-created）
    el.setAttribute('allowpopups', '');
    el.style.cssText = 'width:100%;height:100%;border:0;display:flex;background:#fff';
    host.appendChild(el);
    viewRef.current = el;

    const onReady = () => {
      setReady(true);
      setUrl(el.getURL() || HOME);
      refreshNav();
      void syncLogin();
    };
    const onNav = (e: Event) => {
      const detail = (e as unknown as { url?: string }).url || '';
      setUrl(detail || el.getURL() || HOME);
      refreshNav();
      void syncLogin();
    };
    const onStart = () => setLoading(true);
    const onStop = () => {
      setLoading(false);
      setUrl(el.getURL() || HOME);
      refreshNav();
      void syncLogin();
    };
    const onTitle = (e: Event) => {
      const t = (e as unknown as { title?: string }).title || '';
      setTitle(t);
    };
    const onFail = (e: Event) => {
      const ev = e as unknown as { errorCode?: number; errorDescription?: string; validatedURL?: string };
      // -3 是用户中途取消（点了别的链接），不算失败
      if (ev.errorCode === -3) return;
      setFailed(`${ev.errorDescription || '页面加载失败'}${ev.errorCode ? `（${ev.errorCode}）` : ''}`);
    };
    const onGone = () => setFailed('');

    el.addEventListener('dom-ready', onReady);
    el.addEventListener('did-navigate', onNav);
    el.addEventListener('did-navigate-in-page', onNav);
    el.addEventListener('did-start-loading', onStart);
    el.addEventListener('did-stop-loading', onStop);
    el.addEventListener('page-title-updated', onTitle);
    el.addEventListener('did-fail-load', onFail);
    el.addEventListener('did-start-navigation', onGone);

    return () => {
      el.removeEventListener('dom-ready', onReady);
      el.removeEventListener('did-navigate', onNav);
      el.removeEventListener('did-navigate-in-page', onNav);
      el.removeEventListener('did-start-loading', onStart);
      el.removeEventListener('did-stop-loading', onStop);
      el.removeEventListener('page-title-updated', onTitle);
      el.removeEventListener('did-fail-load', onFail);
      el.removeEventListener('did-start-navigation', onGone);
      el.remove();
      viewRef.current = null;
      setReady(false);
    };
  }, [desktop, refreshNav, syncLogin]);

  // 外部要求导航（播放器「网页播放」/ 下载页「网页打开」）
  useEffect(() => {
    if (!target || !target.url) return;
    const el = viewRef.current;
    if (!el) return;
    try {
      el.loadURL(target.url);
    } catch {
      /* webview 还没准备好时忽略，等待下一次点击 */
    }
  }, [target]);

  const parsed = parseBiliInput(url);
  const downloadable = parsed.kind === 'url' || parsed.kind === 'short' || parsed.kind === 'bvid' || parsed.kind === 'av';

  const go = (fn: (el: WebviewEl) => void) => {
    const el = viewRef.current;
    if (!el) return;
    try {
      fn(el);
    } catch {
      /* 导航未就绪时忽略点击 */
    }
  };

  if (!desktop) {
    if (!active) return null;
    return (
      <div className="card rise-in">
        <StateBlock
          icon={<IconTv className="h-5 w-5" />}
          title="内嵌网页版只在桌面端可用"
          desc="网页版没有 Electron 的 webview 能力。你仍然可以在「发现」页在线播放或下载视频，或者到系统浏览器里打开 B站。"
        >
          <button
            type="button"
            onClick={() => window.open(HOME, '_blank', 'noopener,noreferrer')}
            className="btn btn-bili btn-sm"
          >
            <IconExternal className="h-3.5 w-3.5" /> 在浏览器里打开 B站
          </button>
        </StateBlock>
      </div>
    );
  }

  const navBtn = 'grid h-8 w-8 flex-shrink-0 place-items-center rounded-[10px] text-[#5c6573] transition-colors hover:bg-[#f3fafd] hover:text-[#38414f] disabled:opacity-30 disabled:hover:bg-transparent';

  return (
    <section className={`card overflow-hidden !p-0 ${active ? 'rise-in' : 'hidden'}`}>
      {/* 工具栏：白色胶囊质感，与整体界面一致 */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#eef0f5] bg-[#f7f8fb] px-2.5 py-2 md:px-3.5">
        <button type="button" onClick={() => go((el) => el.goBack())} disabled={!nav.back} title="后退" className={navBtn}>
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>
        <button type="button" onClick={() => go((el) => el.goForward())} disabled={!nav.forward} title="前进" className={navBtn}>
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
        <button type="button" onClick={() => go((el) => el.reload())} title="刷新" className={navBtn}>
          <IconRefresh className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button type="button" onClick={() => go((el) => el.loadURL(HOME))} title="回到 B站 首页" className={navBtn}>
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 10.5L12 3l9 7.5" />
            <path d="M5.5 9.5V21h13V9.5" />
          </svg>
        </button>

        {/* 地址 / 标题胶囊 */}
        <div className="mx-1 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-xl border border-[#e8ebf1] bg-white px-3 shadow-inner">
          <span className="flex-shrink-0 text-[#00a1d6]"><IconTv className="h-3.5 w-3.5" /></span>
          <span className="truncate text-[11px] text-[#4c5563]">{title || url}</span>
        </div>

        <span
          className={`badge hidden flex-shrink-0 sm:inline-flex ${loggedIn ? 'badge-green' : 'badge-amber'}`}
          title={loggedIn ? '登录态保存在本机 webview 分区，下载与 1080P 已可用' : '在网页右上角登录后，1080P 下载会自动解锁'}
        >
          {loggedIn ? '已登录 · 1080P 可用' : '未登录 · 登录解锁 1080P'}
        </span>

        <button
          type="button"
          onClick={() => onDownload(url)}
          disabled={!downloadable}
          title={downloadable ? '把这个视频交给下载页解析' : '当前页面不是视频页'}
          className="btn btn-bili btn-sm flex-shrink-0"
        >
          <IconDownload className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">下载这个视频</span>
          <span className="sm:hidden">下载</span>
        </button>
      </div>

      {failed && (
        <div className="flex items-center gap-2 border-b border-[#f6d5d5] bg-[#fdeeee] px-3.5 py-1.5 text-[11px] text-[#cf4a4a]">
          <span className="flex-1 truncate">{failed}</span>
          <button type="button" onClick={() => go((el) => el.reload())} className="flex-shrink-0 underline hover:no-underline">重试</button>
        </div>
      )}

      {/* 网页内容区 */}
      <div
        ref={hostRef}
        className="h-[calc(100vh-21rem)] min-h-[460px] w-full bg-white"
        data-bili-browser={ready ? 'ready' : 'loading'}
      />

      {/* 底部提示 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[#eef0f5] bg-[#f7f8fb] px-3.5 py-2.5 text-[11px] text-[#8a92a0]">
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-[#00a1d6]" />
          在网页版里刷推荐、搜索、登录 B站，登录态会自动同步到发现页与下载。
        </span>
        <span className="ml-auto hidden text-[#b4bbc7] sm:inline">看到想留的视频，点右上角「下载这个视频」</span>
      </div>
    </section>
  );
}
