/**
 * 敏感串存储（IndexedDB）
 *
 * 跟 `credential-store.ts` 的思路一致：B站 的 `SESSDATA` 等于登录态，不能明文塞进
 * localStorage（那里会被「清除本地设置」和任何页面脚本读到）。这里单独开一个库，
 * 只在需要拉 1080P 时取出来交给主进程，主进程也只放在局部变量里发一次请求头。
 */

const DB_NAME = 'PenModsSecrets';
const STORE = 'kv';
let dbPromise: Promise<IDBDatabase> | null = null;

function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前环境不支持 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'k' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('打开本地存储失败'));
  });
  return dbPromise;
}

export async function getSecret(key: string): Promise<string> {
  try {
    const db = await getDB();
    return await new Promise<string>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(typeof req.result?.v === 'string' ? req.result.v : '');
      req.onerror = () => reject(req.error);
    });
  } catch {
    return '';
  }
}

export async function setSecret(key: string, value: string): Promise<void> {
  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    if (value) tx.objectStore(STORE).put({ k: key, v: value });
    else tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function clearSecret(key: string): Promise<void> {
  return setSecret(key, '');
}

/** B站 登录态 Cookie 的名字 */
export const SESSDATA_KEY = 'bili_sessdata';
