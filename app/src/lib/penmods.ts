import { ghGet } from './github';
import type { AdbManager } from './adb';

/**
 * PenMods 官方发布（Lyrecoul/PenMods）读取与解析。
 *
 * 安装器不再自带 58MB 的内置文件，全部改成运行时从最新 Release 拉取：
 * 组件清单（components.json）决定能勾选哪些组件，每个组件是一份 zip；
 * 设备端由 PenMods 自带的更新启动器（/userdata/PenMods/penmods-update）stage 后生效。
 */
export const PENMODS_REPO = 'Lyrecoul/PenMods';

/** 更新启动器路径（PenMods 从 V2.7.0 起随完整包安装） */
export const UPDATER_PATH = '/userdata/PenMods/penmods-update';
/** 老流程（首次安装 / 无启动器）的目录 */
export const MOD_DIR = '/userdata/PenMods';

/** 组件 id → 界面上的中文名与说明 */
export const COMPONENT_INFO: Record<string, { name: string; description: string }> = {
  core: { name: 'PenMods 主程序', description: 'Mod 运行时、文件管理器、AI 助手等全部功能' },
  player: { name: '视频播放器', description: '用 ffmpeg 内嵌播放视频，替代系统播放器' },
  mathjax: { name: 'MathJax 公式渲染', description: '聊天与阅读里的 LaTeX 公式渲染' },
  ppocr: { name: 'PP-OCRv5 识别', description: '本地离线 OCR（拍照取词、公式识别）' },
};

/** 组件在界面上的排序（未知组件排在最后） */
const COMPONENT_ORDER = ['core', 'player', 'mathjax', 'ppocr'];

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

export interface PenmodsRelease {
  tag: string;
  publishedAt: string;
  /** components.json 资产（清单） */
  catalogAsset: ReleaseAsset | null;
  /** update_vX.zip（完整包 / 迁移包，含更新启动器） */
  updateZip: ReleaseAsset | null;
  assets: ReleaseAsset[];
}

interface RawRelease {
  tag_name?: string;
  published_at?: string;
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>;
}

/** 读取 Lyrecoul/PenMods 最新 Release 的资产列表 */
export async function fetchLatestRelease(): Promise<PenmodsRelease> {
  const raw = await ghGet<RawRelease>(`/repos/${PENMODS_REPO}/releases/latest`);
  const assets: ReleaseAsset[] = (raw.assets || [])
    .filter((a) => a && a.name && a.browser_download_url)
    .map((a) => ({ name: String(a.name), size: Number(a.size) || 0, url: String(a.browser_download_url) }));

  return {
    tag: String(raw.tag_name || ''),
    publishedAt: String(raw.published_at || ''),
    catalogAsset: assets.find((a) => a.name === 'components.json') || null,
    updateZip: assets.find((a) => /^update_.*\.zip$/i.test(a.name)) || null,
    assets,
  };
}

export interface ComponentOption {
  id: string;
  name: string;
  description: string;
  version: string;
  size: number;
  sha256: string;
  md5: string;
  download: string;
  note: string;
  healthProtocol?: number;
  required?: boolean;
}

interface CatalogVersion {
  version?: number[] | string;
  arch?: string;
  channel?: string;
  download?: string;
  md5?: string;
  sha256?: string;
  size?: number;
  unpacked_size?: number;
  model?: string;
  note?: string;
  health_protocol?: number;
}

interface CatalogComponent {
  id?: string;
  name?: string;
  versions?: CatalogVersion[];
}

function versionString(v: number[] | string | undefined): string {
  if (Array.isArray(v)) return v.join('.');
  return String(v || '');
}

/** 版本号比较：只比数字段，缺位补 0 */
export function compareVersion(a: string, b: string): number {
  const pa = String(a).split('.').map((n) => Number(n) || 0);
  const pb = String(b).split('.').map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 解析 components.json：每个组件取最新的 aarch64 版本。
 * 只保留有 sha256 与下载地址的版本 —— 没有哈希就没法校验，宁可不让装。
 */
export function parseCatalog(json: unknown, model?: string): ComponentOption[] {
  const root = json as { components?: CatalogComponent[] } | null;
  const list = Array.isArray(root?.components) ? root!.components! : [];
  const out: ComponentOption[] = [];

  for (const comp of list) {
    const id = String(comp?.id || '').trim();
    if (!id) continue;
    const versions = (comp.versions || []).filter(
      (v) => v && v.download && v.sha256 && String(v.download).startsWith('https://'),
    );
    if (!versions.length) continue;

    const usable = versions.filter((v) => (v.arch || 'aarch64') === 'aarch64');
    const pool = usable.length ? usable : versions;
    const withModel = model ? pool.filter((v) => !v.model || v.model === model) : pool;
    const candidates = withModel.length ? withModel : pool;

    let latest = candidates[0];
    for (const v of candidates) {
      if (compareVersion(versionString(v.version), versionString(latest.version)) > 0) latest = v;
    }

    const info = COMPONENT_INFO[id];
    out.push({
      id,
      name: info?.name || String(comp.name || id),
      description: info?.description || String(latest.note || ''),
      version: versionString(latest.version) || '0.0.0',
      size: Number(latest.size) || 0,
      sha256: String(latest.sha256 || ''),
      md5: String(latest.md5 || ''),
      download: String(latest.download),
      note: String(latest.note || ''),
      healthProtocol: latest.health_protocol,
      required: id === 'core',
    });
  }

  return out.sort((a, b) => {
    const ia = COMPONENT_ORDER.indexOf(a.id);
    const ib = COMPONENT_ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
}

/** 拉取并解析组件清单 */
export async function fetchCatalog(asset: ReleaseAsset, model?: string): Promise<ComponentOption[]> {
  const text = await fetchText(asset.url);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('组件清单不是合法 JSON，可能下载到了错误页');
  }
  const items = parseCatalog(json, model);
  if (!items.length) throw new Error('组件清单里没有可安装的组件');
  return items;
}

/** 走本地 /api/dl 代理下载（渲染进程直连会被 CORS 拦） */
export function proxyUrl(url: string): string {
  return '/api/dl?url=' + encodeURIComponent(url);
}

async function fetchText(url: string): Promise<string> {
  const resp = await fetch(proxyUrl(url), { signal: AbortSignal.timeout(30_000) });
  if (!resp.ok) {
    throw new Error(`下载组件清单失败（HTTP ${resp.status}）`);
  }
  return resp.text();
}

/** GitHub 内容镜像，直连不通时依次尝试 */
const GH_MIRRORS = ['https://gh-proxy.com', 'https://ghproxy.net'];

/**
 * 同一个资产可能的下载地址：原地址 + GitHub 镜像。
 * 国内直连 github.com / raw.githubusercontent.com 经常超时或被证书拦截，
 * jsDelivr 又会 301 到 raw，所以统一给出镜像候选。
 */
export function candidateUrls(url: string): string[] {
  const out = [url];
  try {
    const u = new URL(url);
    if (/^(github\.com|objects\.githubusercontent\.com|raw\.githubusercontent\.com|gist\.githubusercontent\.com|codeload\.github\.com)$/.test(u.hostname)) {
      for (const m of GH_MIRRORS) out.push(`${m}/${url}`);
    } else if (/^(cdn|fastly|gcore|testingcf)\.jsdelivr\.net$/.test(u.hostname)) {
      // jsDelivr 各源站不互通，cdn 挂了换 fastly 往往就能过
      if (u.hostname !== 'fastly.jsdelivr.net') {
        out.push(`https://fastly.jsdelivr.net${u.pathname}${u.search}`);
      }
      // /gh/owner/repo@version/path → raw.githubusercontent.com/owner/repo/version/path
      const m = /^\/(?:gh|npm)\/([^/@]+)\/([^@/]+)(?:@([^/]+))?\/(.+)$/.exec(u.pathname);
      if (m) {
        const raw = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3] || 'HEAD'}/${m[4]}`;
        out.push(raw);
        for (const mir of GH_MIRRORS) out.push(`${mir}/${raw}`);
      }
    }
  } catch {
    /* 非法 URL 就只用原地址 */
  }
  return out;
}

async function fetchAsset(url: string, onProgress?: (pct: number) => void): Promise<Uint8Array> {
  const resp = await fetch(proxyUrl(url), { signal: AbortSignal.timeout(10 * 60_000) });
  if (!resp.ok) {
    let detail = '';
    try {
      const body = (await resp.json()) as { error?: string };
      detail = body.error ? `：${body.error}` : '';
    } catch {
      /* 不是 JSON 就算了 */
    }
    throw new Error(`下载失败（HTTP ${resp.status}）${detail}`);
  }

  const total = Number(resp.headers.get('content-length') || 0);
  const body = resp.body;
  if (!body) {
    const buf = new Uint8Array(await resp.arrayBuffer());
    onProgress?.(100);
    return buf;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value);
    received += value.length;
    if (total > 0) onProgress?.(Math.min(99, Math.round((received / total) * 100)));
  }

  const out = new Uint8Array(received);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  onProgress?.(100);
  return out;
}

/** 下载一个资产，边下边报进度（0-100）；直连失败时自动换镜像重试 */
export async function downloadAsset(
  url: string,
  onProgress?: (pct: number) => void,
): Promise<Uint8Array> {
  const urls = candidateUrls(url);
  let lastError: Error | null = null;
  for (let i = 0; i < urls.length; i++) {
    try {
      return await fetchAsset(urls[i], onProgress);
    } catch (e) {
      lastError = e as Error;
      // 换下一个镜像重试前把进度拨回 0，避免进度条停在半截
      onProgress?.(0);
    }
  }
  throw lastError ?? new Error('下载失败');
}

/** 算 sha256（十六进制小写），用于和清单/descriptor 对账 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 设备端 stage 需要的描述文件（字段与 tools/package_update.py 输出的 descriptor 对齐） */
export function buildDescriptor(comp: ComponentOption, actualSha: string, actualSize: number): string {
  const descriptor: Record<string, unknown> = {
    id: comp.id,
    version: comp.version,
    size: actualSize,
    sha256: actualSha,
    download: comp.download,
    model: 'YDP02X',
    arch: 'aarch64',
    channel: 'dev',
    note: comp.note || '',
  };
  if (comp.healthProtocol) descriptor.health_protocol = comp.healthProtocol;
  if (comp.id === 'core' && comp.md5) descriptor.md5 = comp.md5;
  return JSON.stringify(descriptor, null, 2);
}

/**
 * 把 fetch / TLS 的英文报错翻成人话。
 * 这台机器上常见的失败是「代理做了 TLS 中间人但证书没被信任」。
 */
export function friendlyFetchError(message: string): string {
  if (/UNABLE_TO_VERIFY_LEAF_SIGNATURE|self.signed|CERT_|certificate/i.test(message)) {
    return '证书校验失败：本机可能有代理/加速器在做 TLS 中间人解密，请先关掉它或换一个网络再试';
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) return '域名解析失败，检查网络或代理设置';
  if (/ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(message)) return '连不上 GitHub，检查网络后点「刷新」重试';
  if (/host not allowed/i.test(message)) return '下载地址不在允许的域名白名单里';
  return message;
}

/** 人读的文件大小 */
export function formatSize(bytes: number): string {
  if (!bytes) return '未知大小';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

/**
 * 把 core 组件 zip 拆成老流程需要的单个文件。
 * 老设备没有更新启动器，只能按「推 libPenMods.so + patch.sh」的方式装。
 */
export async function extractCoreLibs(zipData: Uint8Array): Promise<Array<{ name: string; data: Uint8Array }>> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(zipData);
  const out: Array<{ name: string; data: Uint8Array }> = [];
  for (const name of ['libPenMods.so', 'libPenModsResources.so']) {
    const entry = zip.file(name);
    if (!entry) continue;
    out.push({ name, data: await entry.async('uint8array') });
  }
  if (!out.length) throw new Error('core 包里没有 libPenMods.so，文件可能已损坏');
  return out;
}

/** 设备上是否装了更新启动器（V2.7.0 起随完整包提供） */
export async function hasUpdater(adb: AdbManager): Promise<boolean> {
  try {
    const out = await adb.shellCommand(`test -x ${UPDATER_PATH} && echo PM_UPDATER_OK || echo PM_UPDATER_MISSING`);
    return /PM_UPDATER_OK/.test(out);
  } catch {
    return false;
  }
}

/** 手动拖入的文件分类结果 */
export type ManualKind = 'update' | 'component' | 'legacy' | 'so' | 'unknown';

export interface ManualBundle {
  kind: ManualKind;
  fileName: string;
  /** 原始文件，安装时再读字节 */
  file: File;
  /** 识别出来的组件 id（component 时有效） */
  componentId?: string;
  /** zip 里的顶层文件（用于给用户看「识别到什么」） */
  entries: string[];
  /** so 直接就是动态库 */
  data?: Uint8Array;
}

/** 组件包特征：顶层出现这些名字，就认为是某个组件的 payload zip */
const COMPONENT_MARKERS: Array<{ id: string; test: (e: string) => boolean }> = [
  { id: 'player', test: (e) => e.startsWith('FFmpegPlayer/') },
  { id: 'mathjax', test: (e) => e.startsWith('mathjax-server') },
  { id: 'ppocr', test: (e) => e === 'libyocr.so' || e.startsWith('models/') },
  { id: 'core', test: (e) => e === 'libPenMods.so' || e === 'libPenModsResources.so' },
];

/**
 * 识别用户拖进来的文件：
 * - `update_*.zip`（含 `_do_update.sh`）→ 官方完整包，装完就有更新启动器
 * - 组件 zip（含 libPenMods.so / FFmpegPlayer/ 等）→ 直接 stage
 * - 老式自定义包（含 patch.sh + misc/）→ 走老流程
 * - 单个 `.so` → 快速更新动态库
 */
export async function analyzeManualFile(file: File): Promise<ManualBundle> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.so')) {
    return {
      kind: 'so',
      fileName: file.name,
      file,
      entries: [file.name],
      data: new Uint8Array(await file.arrayBuffer()),
    };
  }

  if (!lower.endsWith('.zip')) {
    return { kind: 'unknown', fileName: file.name, file, entries: [] };
  }

  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(file);
  const entries = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
  const flat = entries.map((e) => e.replace(/^[^/]+\//, ''));

  const isUpdate = /^update_.*\.zip$/.test(lower) || flat.includes('_do_update.sh');
  if (isUpdate) return { kind: 'update', fileName: file.name, file, entries };

  if (flat.includes('patch.sh') && entries.some((e) => /(^|\/)misc\//.test(e))) {
    return { kind: 'legacy', fileName: file.name, file, entries };
  }

  for (const marker of COMPONENT_MARKERS) {
    const hit = entries.some(marker.test) || flat.some(marker.test);
    if (hit) {
      return { kind: 'component', fileName: file.name, file, componentId: marker.id, entries };
    }
  }

  return { kind: 'unknown', fileName: file.name, file, entries };
}
