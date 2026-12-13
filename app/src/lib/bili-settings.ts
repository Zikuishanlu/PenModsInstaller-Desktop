/**
 * 视频模块的设置：全部存 localStorage（不含 SESSDATA —— 那个在 secret-store.ts）。
 *
 * 设置页与视频页是两棵独立的组件树，靠这里的订阅把改动同步过去：
 * 设置页保存后 `saveBiliSettings` 会通知订阅者，视频页据此刷新目录/并发数。
 */

export const BILI_KEY = {
  dir: 'bili_dir',
  deviceDir: 'bili_device_dir',
  autoPush: 'bili_auto_push',
  parallel: 'bili_parallel',
} as const;

/** 「清除本地设置」按这份清单清，别漏 */
export const BILI_LOCAL_KEYS: string[] = Object.values(BILI_KEY);

export const DEFAULT_DEVICE_DIR = '/userdisk/Videos';
export const DEFAULT_PARALLEL = 2;

export interface BiliSettings {
  /** 本机保存目录；空串表示还没设过，用主进程给的默认值 */
  dir: string;
  deviceDir: string;
  autoPush: boolean;
  /** 同时下载数 1~3 */
  parallel: number;
}

type Listener = (next: BiliSettings) => void;
const listeners = new Set<Listener>();

function clampParallel(n: unknown): number {
  const v = Math.round(Number(n) || DEFAULT_PARALLEL);
  return Math.min(3, Math.max(1, v));
}

export function loadBiliSettings(): BiliSettings {
  const get = (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  return {
    dir: get(BILI_KEY.dir) || '',
    deviceDir: get(BILI_KEY.deviceDir) || DEFAULT_DEVICE_DIR,
    autoPush: get(BILI_KEY.autoPush) === '1',
    parallel: clampParallel(get(BILI_KEY.parallel) ?? DEFAULT_PARALLEL),
  };
}

export function saveBiliSettings(patch: Partial<BiliSettings>): BiliSettings {
  const next = { ...loadBiliSettings(), ...patch };
  next.parallel = clampParallel(next.parallel);
  try {
    localStorage.setItem(BILI_KEY.dir, next.dir);
    localStorage.setItem(BILI_KEY.deviceDir, next.deviceDir);
    localStorage.setItem(BILI_KEY.autoPush, next.autoPush ? '1' : '0');
    localStorage.setItem(BILI_KEY.parallel, String(next.parallel));
  } catch {
    /* 隐私模式写不进去，本次会话内仍然生效 */
  }
  for (const fn of listeners) {
    try { fn(next); } catch { /* noop */ }
  }
  return next;
}

export function subscribeBiliSettings(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 解析保存目录：用户没设过就去问主进程要默认值（`<下载目录>/PenMods视频`），
 * 顺手写回 localStorage，之后就不用每次问了。
 */
export async function resolveBiliDir(defaultDir: () => Promise<string>): Promise<string> {
  const saved = loadBiliSettings().dir;
  if (saved) return saved;
  try {
    const dir = await defaultDir();
    if (dir) saveBiliSettings({ dir });
    return dir || '';
  } catch {
    return '';
  }
}
