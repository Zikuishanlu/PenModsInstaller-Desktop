/**
 * B站 视频下载 —— 数据类型与纯函数
 *
 * 这里的函数都是纯函数（不联网、不碰 DOM），既给页面用，也给 `tests/smoke.mjs` 断言用。
 * 真正的网络请求与落盘都在主进程（`app/electron/bili.cjs`）：CDN 必须带固定 Referer，
 * 不能开放成 HTTP 代理端点，所以一律走 IPC。
 */

/** 只认这五档画质（B站 qn 编码） */
export type BiliQuality = 16 | 32 | 64 | 80 | 112;

export const QUALITY_LABEL: Record<BiliQuality, string> = {
  16: '360P',
  32: '480P',
  64: '720P',
  80: '1080P',
  112: '1080P+',
};

/** 匿名（没填 SESSDATA）能拿到的最高画质 */
export const ANONYMOUS_MAX_QN = 64;

export const QUALITY_ORDER: BiliQuality[] = [112, 80, 64, 32, 16];

export function isBiliQuality(qn: number): qn is BiliQuality {
  return qn === 16 || qn === 32 || qn === 64 || qn === 80 || qn === 112;
}

export function qualityLabel(qn: number): string {
  return isBiliQuality(qn) ? QUALITY_LABEL[qn] : `qn${qn}`;
}

export interface BiliPage {
  page: number;
  cid: number;
  part: string;
  duration: number;
}

export interface BiliVideoInfo {
  bvid: string;
  aid: number;
  title: string;
  pic: string;
  ownerName: string;
  duration: number;
  pages: BiliPage[];
}

export interface BiliTrack {
  id: number;
  codecs: string;
  width?: number;
  height?: number;
  bandwidth: number;
}

export interface BiliPlayInfo {
  mode: 'durl' | 'dash';
  quality: number;
  accept: number[];
  size: number;
  tracks?: { video: BiliTrack[]; audio: BiliTrack[] };
}

/** 本机已下载的文件（主进程 `readdir` + `stat` 的结果） */
export interface BiliLocalItem {
  name: string;
  path: string;
  size: number;
  mtime: number;
}

export type BiliTaskPhase =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'merging'
  | 'pushing'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface BiliTask {
  taskId: string;
  bvid: string;
  cid: number;
  page: number;
  title: string;
  part: string;
  qn: BiliQuality;
  phase: BiliTaskPhase;
  pct: number;
  received: number;
  total: number;
  localPath?: string;
  error?: string;
  pushed?: boolean;
  /** 1080P 用 ffmpeg 合并过；false 表示没合并（机器上没有 ffmpeg），由 UI 提示 */
  merged?: boolean;
}

/** 主进程推送的进度事件 */
export interface BiliProgressEvent {
  taskId: string;
  phase: BiliTaskPhase | 'downloading';
  received: number;
  total: number;
  pct: number;
  path?: string;
  error?: string;
  merged?: boolean;
}

// ───────────────────────── 输入解析 ─────────────────────────

export type BiliInputKind = 'bvid' | 'av' | 'url' | 'short' | 'invalid';

export interface BiliParsedInput {
  kind: BiliInputKind;
  bvid?: string;
  aid?: number;
  page: number;
}

const BV_RE = /^bv[0-9A-Za-z]{10}$/i;
const AV_RE = /^av(\d{1,12})$/i;
const URL_BV_RE = /bilibili\.com\/video\/(BV[0-9A-Za-z]{10})/i;
const URL_AV_RE = /bilibili\.com\/video\/av(\d{1,12})/i;
const SHORT_RE = /^(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)/i;

function readPageParam(input: string): number {
  // ?p=3 / &p=3 ；没写或写坏了都按第 1 P
  const m = /[?&]p=(\d{1,4})/.exec(input);
  if (!m) return 1;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/**
 * 认出用户粘进来的东西。
 * 支持：BV1xx…、小写 bv 前缀、av12345、完整链接（含 ?p=3）、b23.tv / bili2233.cn 短链。
 */
export function parseBiliInput(raw: string): BiliParsedInput {
  const input = String(raw ?? '').trim();
  const page = readPageParam(input);
  if (!input) return { kind: 'invalid', page: 1 };

  // 短链：主进程负责跟随跳转，这里只认出来
  if (SHORT_RE.test(input)) return { kind: 'short', page };

  const urlBv = URL_BV_RE.exec(input);
  if (urlBv) return { kind: 'url', bvid: 'BV' + urlBv[1].slice(2), page };

  const urlAv = URL_AV_RE.exec(input);
  if (urlAv) return { kind: 'url', aid: Number(urlAv[1]), page };

  if (BV_RE.test(input)) return { kind: 'bvid', bvid: 'BV' + input.slice(2), page };

  const av = AV_RE.exec(input);
  if (av) return { kind: 'av', aid: Number(av[1]), page };

  return { kind: 'invalid', page: 1 };
}

// ───────────────────────── 文件名 ─────────────────────────

/** Windows 不允许的字符 + ASCII 控制字符；另外把全角空格收敛成普通空格 */
function sanitizeNamePart(s: string): string {
  return s
    .replace(/[<>:"/\\|?*]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, ''); // Windows 不允许文件名以点或空格结尾
}

const MAX_NAME_BYTES = 120;
const encoder = new TextEncoder();

function truncateToBytes(s: string, maxBytes: number): string {
  if (encoder.encode(s).length <= maxBytes) return s;
  let out = s;
  // 按码点回退，避免把 emoji / 中文截成半个字符
  while (out.length && encoder.encode(out).length > maxBytes) out = out.slice(0, -1);
  return out;
}

/**
 * 生成落盘文件名：`标题 [P{page}] {画质}.mp4`
 * 标题里的非法字符会被去掉、连续空白压成一个空格，整体按 UTF-8 截到 ≤120 字节。
 */
export function videoFileName(info: BiliVideoInfo, page: number, qn: BiliQuality): string {
  const title = sanitizeNamePart(info?.title || '') || info?.bvid || 'video';
  const pg = Number.isFinite(page) && page > 0 ? page : 1;
  const suffix = ` [P${pg}] ${qualityLabel(qn)}.mp4`;
  const budget = MAX_NAME_BYTES - encoder.encode(suffix).length;
  const base = truncateToBytes(title, Math.max(8, budget)) || info?.bvid || 'video';
  return sanitizeNamePart(base) + suffix;
}

// ───────────────────────── playurl 归一化 ─────────────────────────

interface RawDashTrack {
  id?: number;
  baseUrl?: string;
  base_url?: string;
  bandwidth?: number;
  codecs?: string;
  width?: number;
  height?: number;
}

/** 从 DASH 轨里挑「这次要下载的那条」：先按画质匹配，再优先 avc（兼容性最好），最后取码率最高 */
export function pickVideoTrack(tracks: BiliTrack[], quality: number): BiliTrack | undefined {
  const same = tracks.filter((t) => t.id === quality);
  const pool = same.length ? same : tracks;
  if (!pool.length) return undefined;
  const avc = pool.filter((t) => /^avc/i.test(t.codecs || ''));
  const list = avc.length ? avc : pool;
  return list.reduce((best, t) => (t.bandwidth > best.bandwidth ? t : best), list[0]);
}

export function pickAudioTrack(tracks: BiliTrack[]): BiliTrack | undefined {
  if (!tracks.length) return undefined;
  return tracks.reduce((best, t) => (t.bandwidth > best.bandwidth ? t : best), tracks[0]);
}

/**
 * 把 `x/player/playurl` 的两种响应统一成 `BiliPlayInfo`：
 *  - `fnval=1` → `durl`（音视频已合好的 mp4，匿名 720P 走这条）
 *  - `fnval=16` → `dash`（音视频分离，1080P 必须本地合并）
 */
export function normalizePlayInfo(json: any): BiliPlayInfo {
  const data = json && typeof json === 'object' && json.data ? json.data : json || {};
  const quality = Number(data.quality) || 0;
  const accept: number[] = Array.isArray(data.accept_quality)
    ? data.accept_quality.map(Number).filter((n: number) => Number.isFinite(n))
    : [];

  if (Array.isArray(data.dash?.video) && data.dash.video.length) {
    const toTrack = (t: RawDashTrack): BiliTrack => ({
      id: Number(t.id) || 0,
      codecs: String(t.codecs || ''),
      width: t.width ? Number(t.width) : undefined,
      height: t.height ? Number(t.height) : undefined,
      bandwidth: Number(t.bandwidth) || 0,
    });
    const video: BiliTrack[] = (data.dash.video as RawDashTrack[]).map(toTrack);
    const audio: BiliTrack[] = Array.isArray(data.dash.audio)
      ? (data.dash.audio as RawDashTrack[]).map(toTrack)
      : [];
    const duration = Number(data.dash.duration) || Number(data.timelength) / 1000 || 0;
    const v = pickVideoTrack(video, quality);
    const a = pickAudioTrack(audio);
    // DASH 没有现成的体积，只能按 码率 × 时长 / 8 估算
    const size = Math.round((((v?.bandwidth || 0) + (a?.bandwidth || 0)) * duration) / 8);
    return {
      mode: 'dash',
      quality,
      accept: accept.length ? accept : video.map((t) => t.id),
      size,
      tracks: { video, audio },
    };
  }

  const durl = Array.isArray(data.durl) ? data.durl : [];
  const size = durl.reduce((sum: number, d: any) => sum + (Number(d?.size) || 0), 0);
  return {
    mode: 'durl',
    quality,
    accept: accept.length ? accept : quality ? [quality] : [],
    size,
  };
}

// ───────────────────────── 杂项 ─────────────────────────

/** 秒 → `12:34` / `1:02:03` */
export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * 主进程抛错时会把 B站 的返回码编进 message：`bili:-404:啥啥`。
 * 注意 Electron 的 ipc 还会在前面加一层 `Error invoking remote method '…'`，
 * 所以这里用「找得到就行」的正则，而不是锚定行首。
 */
export function parseBiliError(err: unknown): { code: number; message: string; raw: string } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const m = /bili:(-?\d+):([\s\S]*)$/.exec(raw);
  if (m) return { code: Number(m[1]), message: m[2] || '', raw };
  return { code: 0, message: raw, raw };
}

const NETWORK_HINT = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|超时|timed? ?out/i;

/** B站返回码 / 网络异常 → 给用户看的中文 */
export function friendlyBiliError(code: number, message = ''): string {
  const msg = String(message || '');
  const codeNum = Number(code) || 0;

  if (codeNum === -404 || codeNum === -400 || codeNum === 62002) return '视频不存在或已删除';
  if (codeNum === -403 || codeNum === -101 || codeNum === 61000 || codeNum === 87007) {
    return '这个清晰度需要登录，去设置里填 SESSDATA';
  }
  if (codeNum === -352 || codeNum === -412) return '被 B站风控拦了，稍后再试（也可以检查 SESSDATA 是否过期）';
  if (codeNum === -509) return '请求太频繁，被 B站限流了，等一会儿再试';
  if (codeNum === 87008) return '该视频需要大会员，只能下载 720P';

  if (NETWORK_HINT.test(msg) || /网络|连不上/.test(msg)) return '连不上 B站，检查网络或稍后再试';
  if (!codeNum && !msg) return '解析失败，稍后再试';
  return msg || `解析失败（${codeNum}），稍后再试`;
}

/** 页面里统一用它把异常变成一句话 */
export function describeBiliError(err: unknown): string {
  const { code, message, raw } = parseBiliError(err);
  return friendlyBiliError(code, message || raw);
}
