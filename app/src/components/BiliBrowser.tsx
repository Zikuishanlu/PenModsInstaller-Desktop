import { useCallback, useEffect, useRef, useState } from 'react';
import { parseBiliInput } from '../lib/bilibili';
import { getBiliBridge, isBiliAvailable } from '../lib/bili-client';
import { IconRefresh, IconUpload } from './icons';

/**
 * 内嵌 B站 浏览器。
 *
 * 为什么要做成「浏览器」而不是只留输入框：B站 的推荐流、搜索、动态都靠 page 里的 JS 跑，
 * 只有真的把站点加载进来，用户才能像打开 B站 一样刷；登录也走官方页面（扫码 / 密码），
 * 登录态落在 webview 的分区里，主进程再把 SESSDATA 读出来给 1080P 下载用。
 *
 * 实现约束：
 * - 用命令式创建 `<webview>`：它有 loadURL/goBack 等方法，JSX 里当普通标签用拿不到这些方法，
 *   而且 TS 不认识这个标签。
 * - 站内链接留在 webview（主进程 `web-contents-created` 里拦 window.open），站外链接走系统浏览器。
 * - 网页版（非 Electron）没有 webview，退回一段说明 + 在系统浏览器里打开的按钮。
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
  /** 用户在页面里点「下载这个视频」时把当前视频链接交给下载流程 */
  onDownload: (url: string) => void;
  /** 拿到（或丢了）登录态时回调；sessdata 为空串表示未登录 */
  onLogin: (sessdata: string) => void;
}

export function BiliBrowser({ onDownload, onLogin }: BiliBrowserProps) {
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
      setFailed(`${ev.errorDescription || '页面加载失败'}${ev.errorCode ? ` (${ev.errorCode})` : ''}`);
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
    };
  }, [desktop, refreshNav, syncLogin]);

  const parsed = parseBiliInput(url);
  const downloadable = parsed.kind === 'url' || parsed.kind === 'short';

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
    return (
      <section className="card space-y-2">
        <p className="text-xs font-medium text-[#0f172a]">内嵌浏览只在桌面端可用</p>
        <p className="text-[11px] text-[#64748b]">
          网页版拿不到 Electron 的 webview 能力，请用桌面端安装器打开「视频 → 浏览」；
          或者先去 B站 复制链接，回到「下载」页粘贴。
        </p>
        <button
          onClick={() => window.open(HOME, '_blank', 'noopener,noreferrer')}
          className="text-[11px] px-3 py-1.5 border border-[#e2e8f0] rounded-lg hover:bg-[#f8fafc]"
        >
          在浏览器里打开 B站
        </button>
      </section>
    );
  }

  return (
    <section className="card !p-0 overflow-hidden">
      {/* 工具栏 */}
      <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-[#e2e8f0] bg-[#f8fafc]">
        <button
          onClick={() => go((el) => el.goBack())}
          disabled={!nav.back}
          title="后退"
          className="w-7 h-7 grid place-items-center rounded-md text-[#475569] hover:bg-white hover:text-[#0f172a] disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          onClick={() => go((el) => el.goForward())}
          disabled={!nav.forward}
          title="前进"
          className="w-7 h-7 grid place-items-center rounded-md text-[#475569] hover:bg-white hover:text-[#0f172a] disabled:opacity-30 disabled:hover:bg-transparent"
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M9 18l6-6-6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button
          onClick={() => go((el) => el.reload())}
          title="刷新"
          className="w-7 h-7 grid place-items-center rounded-md text-[#475569] hover:bg-white hover:text-[#0f172a]"
        >
          <IconRefresh className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          onClick={() => go((el) => el.loadURL(HOME))}
          title="回到首页"
          className="w-7 h-7 grid place-items-center rounded-md text-[#475569] hover:bg-white hover:text-[#0f172a]"
        >
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 10.5L12 3l9 7.5M5.5 9.5V21h13V9.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>

        <div className="flex-1 min-w-0 mx-1">
          <div className="flex items-center gap-1.5 px-2.5 h-7 rounded-md bg-white border border-[#e2e8f0]">
            <span className="text-[10px] text-[#94a3b8] flex-shrink-0">{loggedIn ? '已登录' : '未登录'}</span>
            <span className="text-[11px] text-[#475569] truncate font-mono">{title || url}</span>
          </div>
        </div>

        <span
          className={`text-[10px] px-1.5 py-0.5 rounded flex-shrink-0 ${
            loggedIn ? 'bg-[#ecfdf5] text-[#059669]' : 'bg-[#fffbeb] text-[#d97706]'
          }`}
          title={loggedIn ? '登录态存在本机 webview 分区里，可下载 1080P' : '在页面右上角点头像登录后即可下 1080P'}
        >
          {loggedIn ? '1080P 可用' : '登录后可下 1080P'}
        </span>

        <button
          onClick={() => onDownload(url)}
          disabled={!downloadable}
          title={downloadable ? '下载当前视频' : '当前页面不是视频页'}
          className="text-[11px] px-3 h-7 bg-[#2563eb] text-white rounded-md hover:bg-[#1d4ed8] disabled:opacity-40 flex items-center gap-1 flex-shrink-0"
        >
          <IconUpload className="w-3.5 h-3.5" /> 下载这个视频
        </button>
      </div>

      {failed && (
        <div className="px-3 py-1.5 text-[11px] text-[#dc2626] bg-[#fef2f2] border-b border-[#fecaca] flex items-center gap-2">
          <span className="flex-1 truncate">{failed}</span>
          <button onClick={() => go((el) => el.reload())} className="underline hover:no-underline">
            重试
          </button>
        </div>
      )}

      {/* 浏览器本体 */}
      <div
        ref={hostRef}
        className="w-full h-[calc(100vh-19rem)] min-h-[420px] bg-white"
        data-bili-browser={ready ? 'ready' : 'loading'}
      />

      <p className="px-3 py-1.5 text-[10px] text-[#94a3b8] border-t border-[#e2e8f0] bg-[#f8fafc]">
        在这里刷 B站、登录、搜索；看到想下载的视频，点右上「下载这个视频」。
      </p>
    </section>
  );
}
