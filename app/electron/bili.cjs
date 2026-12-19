'use strict';
/**
 * B站 视频下载 —— 主进程实现（只被 main.cjs 引入）
 *
 * 为什么放在主进程而不是 server.cjs 的 `/api/dl`：
 *  1. CDN 必须带固定 `Referer: https://www.bilibili.com/`。如果给 `/api/dl` 加 referer 参数，
 *     等于开放「任意 Referer 注入 + 任意域名转发」，安全上不能接受。
 *  2. 「下载到电脑」需要写文件系统，渲染进程做不到。
 *  3. 主进程直连还顺带解决断点续传（Range + .part 临时文件）、大文件不进渲染进程内存、
 *     切页/刷新不影响任务。
 *
 * 链接安全：直链只接受 `https:`，最多跟随 5 跳重定向，且每一跳都重新校验协议；
 * 这里不维护域名白名单 —— CDN 域名与端口每个视频都不一样（例如
 * `b-xxxx.edge.mountaintoys.cn:4483`），所以只做协议校验 + 「必须是 playurl 刚返回的那条 URL」。
 */
const { app, shell, dialog, ipcMain, session } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const BILI_API = 'https://api.bilibili.com';
const BILI_REFERER = 'https://www.bilibili.com/';
/**
 * 内嵌 B站 浏览器用的会话分区。渲染层 `<webview partition="persist:bili">` 必须与此一致：
 * 用户在页面里扫码/密码登录后，SESSDATA 就存在这个分区里，主进程直接读出来给 playurl 用，
 * 用户不必再手动复制粘贴 Cookie。
 */
const BILI_SESSION_PARTITION = 'persist:bili';
const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/131.0.0.0 Safari/537.36';
const BILI_HEADERS = {
  'User-Agent': BILI_UA,
  Referer: BILI_REFERER,
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

const QUALITY_LABEL = { 16: '360P', 32: '480P', 64: '720P', 80: '1080P', 112: '1080P+' };

const REQUEST_TIMEOUT = 20000;
const MAX_REDIRECTS = 5;
/** 单次读盘上限：推送分块一次 4MB，留一倍余量 */
const MAX_READ_BYTES = 8 * 1024 * 1024;
/** playurl 解析结果缓存（含 CDN 直链，只留在主进程内存里，不回传渲染层） */
const PLAY_CACHE_TTL = 10 * 60 * 1000;
const SHORT_HOSTS = new Set(['b23.tv', 'bili2233.cn', 'bilibili.com', 'www.bilibili.com', 'm.bilibili.com']);

const playCache = new Map(); // key -> { mode, quality, tracks, urls, size, expires }
const tasks = new Map(); // taskId -> { cancel(): void }

/** 错误一律编成 `bili:<code>:<原始信息>`，渲染层用 parseBiliError 解出来翻中文 */
function biliError(code, message) {
  const err = new Error(`bili:${Number(code) || 0}:${message || ''}`);
  err.biliCode = Number(code) || 0;
  return err;
}

function assertHttps(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw biliError(0, '下载地址不合法');
  }
  if (u.protocol !== 'https:') throw biliError(0, '下载地址必须是 https');
  return u;
}

function cookieFor(sessdata) {
  return sessdata ? { Cookie: `SESSDATA=${sessdata}` } : {};
}

/** 发起一次 GET，拿到响应流就返回（不读 body） */
function httpsGet(url, headers, timeout = REQUEST_TIMEOUT) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = https.get(url, { headers }, (res) => resolve({ req, res }));
    } catch (e) {
      return reject(biliError(0, e.message || String(e)));
    }
    req.on('error', (e) => reject(biliError(0, e.message || String(e))));
    req.setTimeout(timeout, () => req.destroy(new Error('请求超时，稍后再试')));
  });
}

function readBody(res, limit = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        res.destroy();
        reject(biliError(0, 'B站返回内容过大'));
        return;
      }
      chunks.push(c);
    });
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    res.on('error', (e) => reject(biliError(0, e.message || String(e))));
  });
}

/** GET 文本，自动跟随重定向（每跳都要求 https） */
async function getText(url, { sessdata, maxRedirects = MAX_REDIRECTS } = {}) {
  let current = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    assertHttps(current);
    const { res } = await httpsGet(current, { ...BILI_HEADERS, ...cookieFor(sessdata) });
    const status = res.statusCode || 0;
    if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
      res.resume();
      current = new URL(res.headers.location, current).href;
      continue;
    }
    const body = await readBody(res);
    if (status >= 400) throw biliError(-status, `HTTP ${status}`);
    return body;
  }
  throw biliError(0, '重定向次数过多');
}

async function fetchJson(url, opts = {}) {
  const text = await getText(url, opts);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw biliError(0, 'B站返回的不是 JSON（可能被风控拦截，稍后再试）');
  }
  if (!json || typeof json !== 'object') throw biliError(0, 'B站返回格式异常');
  if (json.code !== 0) throw biliError(json.code, json.message || '');
  return json.data;
}

// ───────────────────────── 输入解析（与 src/lib/bilibili.ts 保持同一套规则）─────────────────────────

const BV_RE = /^bv[0-9A-Za-z]{10}$/i;
const AV_RE = /^av(\d{1,12})$/i;
const URL_BV_RE = /bilibili\.com\/video\/(BV[0-9A-Za-z]{10})/i;
const URL_AV_RE = /bilibili\.com\/video\/av(\d{1,12})/i;
const SHORT_RE = /^(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn)\/([0-9A-Za-z]+)/i;

function readPageParam(input) {
  const m = /[?&]p=(\d{1,4})/.exec(input);
  if (!m) return 1;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

function parseInput(raw) {
  const input = String(raw || '').trim();
  const page = readPageParam(input);
  if (!input) return { kind: 'invalid', page: 1, raw: input };
  if (SHORT_RE.test(input)) return { kind: 'short', page, raw: input };
  const urlBv = URL_BV_RE.exec(input);
  if (urlBv) return { kind: 'url', bvid: 'BV' + urlBv[1].slice(2), page, raw: input };
  const urlAv = URL_AV_RE.exec(input);
  if (urlAv) return { kind: 'url', aid: Number(urlAv[1]), page, raw: input };
  if (BV_RE.test(input)) return { kind: 'bvid', bvid: 'BV' + input.slice(2), page, raw: input };
  const av = AV_RE.exec(input);
  if (av) return { kind: 'av', aid: Number(av[1]), page, raw: input };
  return { kind: 'invalid', page: 1, raw: input };
}

/** 跟随 b23.tv / bili2233.cn 短链，只允许在 B站 自己的域名里跳 */
async function resolveShort(raw) {
  let current = /^https?:/i.test(raw) ? raw : `https://${raw}`;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = assertHttps(current);
    if (!SHORT_HOSTS.has(u.hostname) && !u.hostname.endsWith('.bilibili.com')) {
      throw biliError(0, '短链跳转到了非 B站域名，已停止');
    }
    if (/\/video\//.test(u.pathname)) return current;
    const { res } = await httpsGet(current, BILI_HEADERS);
    const status = res.statusCode || 0;
    const loc = res.headers.location;
    res.resume();
    if ([301, 302, 303, 307, 308].includes(status) && loc) {
      current = new URL(loc, current).href;
      continue;
    }
    return current;
  }
  throw biliError(0, '短链解析失败，换个链接试试');
}

function httpsPic(pic) {
  const p = String(pic || '');
  if (!p) return '';
  return p.startsWith('//') ? `https:${p}` : p.replace(/^http:\/\//i, 'https://');
}

function mapVideoInfo(data) {
  const pages = Array.isArray(data.pages) && data.pages.length
    ? data.pages.map((p, i) => ({
        page: Number(p.page) || i + 1,
        cid: Number(p.cid) || 0,
        part: String(p.part || `P${i + 1}`),
        duration: Number(p.duration) || 0,
      }))
    : [{ page: 1, cid: Number(data.cid) || 0, part: 'P1', duration: Number(data.duration) || 0 }];
  return {
    bvid: String(data.bvid || ''),
    aid: Number(data.aid) || 0,
    title: String(data.title || ''),
    pic: httpsPic(data.pic),
    ownerName: String(data.owner?.name || ''),
    duration: Number(data.duration) || 0,
    pages,
  };
}

async function fetchVideoInfo(input) {
  let parsed = parseInput(input);
  if (parsed.kind === 'invalid') {
    throw biliError(0, '没认出视频号，支持 BV号 / av号 / 视频链接');
  }
  if (parsed.kind === 'short') {
    const finalUrl = await resolveShort(parsed.raw);
    parsed = parseInput(finalUrl);
    if (parsed.kind === 'invalid') throw biliError(0, '短链里没找到视频号');
  }
  const query = parsed.bvid ? `bvid=${parsed.bvid}` : `aid=${parsed.aid}`;
  const data = await fetchJson(`${BILI_API}/x/web-interface/view?${query}`);
  const info = mapVideoInfo(data);
  info.page = Math.min(Math.max(parsed.page, 1), info.pages.length);
  return info;
}

// ───────────────────────── playurl ─────────────────────────

function pickVideoTrack(tracks, quality) {
  const same = tracks.filter((t) => t.id === quality);
  const pool = same.length ? same : tracks;
  if (!pool.length) return undefined;
  const avc = pool.filter((t) => /^avc/i.test(t.codecs || ''));
  const list = avc.length ? avc : pool;
  return list.reduce((best, t) => (t.bandwidth > best.bandwidth ? t : best), list[0]);
}

function pickAudioTrack(tracks) {
  if (!tracks.length) return undefined;
  return tracks.reduce((best, t) => (t.bandwidth > best.bandwidth ? t : best), tracks[0]);
}

/** 与渲染层 normalizePlayInfo 同一套逻辑；额外保留 CDN 直链（只留在主进程） */
function normalizePlay(data) {
  const quality = Number(data.quality) || 0;
  const accept = Array.isArray(data.accept_quality) ? data.accept_quality.map(Number) : [];

  if (Array.isArray(data.dash?.video) && data.dash.video.length) {
    // B站 每条轨会给一串备用 CDN（baseUrl + backupUrl），主源连不上时要能换：
    // 实测 mcdn 的 :8082 端口经常被掐，不换备用源就下不动音频轨。
    const urlsOf = (t) => {
      const main = t.baseUrl || t.base_url || '';
      const backup = Array.isArray(t.backupUrl) ? t.backupUrl : Array.isArray(t.backup_url) ? t.backup_url : [];
      return [main, ...backup].filter(Boolean);
    };
    const toTrack = (t) => ({
      id: Number(t.id) || 0,
      codecs: String(t.codecs || ''),
      width: t.width ? Number(t.width) : undefined,
      height: t.height ? Number(t.height) : undefined,
      bandwidth: Number(t.bandwidth) || 0,
      urls: urlsOf(t),
    });
    const video = data.dash.video.map(toTrack);
    const audio = Array.isArray(data.dash.audio) ? data.dash.audio.map(toTrack) : [];
    // dash.duration 可能缺，退回 timelength(毫秒)
    const duration = Number(data.dash.duration) || Math.round((Number(data.timelength) || 0) / 1000);
    const v = pickVideoTrack(video, quality);
    const a = pickAudioTrack(audio);
    const size = Math.round((((v?.bandwidth || 0) + (a?.bandwidth || 0)) * duration) / 8);
    return { mode: 'dash', quality, accept, size, tracks: { video, audio }, urls: [] };
  }

  const durl = Array.isArray(data.durl) ? data.durl : [];
  // 每个分段也可能带 backup_url；按段保留候选列表
  const segments = durl
    .map((d) => [d.url, ...(Array.isArray(d.backup_url) ? d.backup_url : [])].filter(Boolean))
    .filter((list) => list.length);
  const size = durl.reduce((sum, d) => sum + (Number(d?.size) || 0), 0);
  return { mode: 'durl', quality, accept, size, tracks: null, segments };
}

async function resolvePlay({ bvid, cid, qn, sessdata }) {
  const quality = Number(qn) || 64;
  // 720P 及以下走 fnval=1：B站 直接给音视频合好的 mp4（不需要 ffmpeg）；
  // 1080P 只能走 fnval=16 拿 DASH 双轨，本地再合并。
  const fnval = quality >= 80 ? 16 : 1;
  const url =
    `${BILI_API}/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}` +
    `&fnval=${fnval}&qn=${quality}${fnval === 16 ? '&fourk=1' : ''}`;
  const data = await fetchJson(url, { sessdata });
  const play = normalizePlay(data);
  const key = `${bvid}:${cid}:${quality}`;
  playCache.set(key, { ...play, expires: Date.now() + PLAY_CACHE_TTL });
  return play;
}

function cacheKeyOf({ bvid, cid, qn }) {
  return `${bvid}:${cid}:${Number(qn) || 64}`;
}

/** 给渲染层看的 playinfo：不含任何 CDN 直链 */
function publicPlay(play) {
  return {
    mode: play.mode,
    quality: play.quality,
    accept: play.accept,
    size: play.size,
    tracks: play.tracks
      ? {
          video: play.tracks.video.map(({ id, codecs, width, height, bandwidth }) => ({
            id, codecs, width, height, bandwidth,
          })),
          audio: play.tracks.audio.map(({ id, codecs, width, height, bandwidth }) => ({
            id, codecs, width, height, bandwidth,
          })),
        }
      : undefined,
  };
}

// ───────────────────────── 文件工具 ─────────────────────────

async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function uniquePath(target) {
  if (!(await exists(target))) return target;
  const ext = path.extname(target);
  const base = ext ? target.slice(0, -ext.length) : target;
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!(await exists(candidate))) return candidate;
  }
  throw biliError(0, '目标目录里同名文件太多，换一个保存目录吧');
}

async function freeBytes(dir) {
  try {
    const s = await fsp.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null; // 拿不到就不拦，别因为平台差异彻底下不了
  }
}

function mb(n) {
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function partPathOf(taskId) {
  return path.join(app.getPath('temp'), 'penmods-bili', `${String(taskId).replace(/[^A-Za-z0-9._-]/g, '_')}.part`);
}

// ───────────────────────── 下载 ─────────────────────────

/**
 * 把一条 CDN 直链下到 .part 文件（支持续传）。
 * 返回 { bytes, total }，其中 total 是本段的总字节数（未知时为 0）。
 */
function downloadOne(url, partPath, { onProgress, registerCancel }) {
  return new Promise(async (resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      err ? reject(err) : resolve(val);
    };

    let existing = 0;
    try {
      existing = (await fsp.stat(partPath)).size;
    } catch {
      existing = 0;
    }

    // 跟随重定向，每一跳都重新校验 https
    let current = url;
    let res = null;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        assertHttps(current);
        const headers = { ...BILI_HEADERS, ...(existing > 0 ? { Range: `bytes=${existing}-` } : {}) };
        const r = await httpsGet(current, headers);
        const status = r.res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && r.res.headers.location) {
          r.res.resume();
          current = new URL(r.res.headers.location, current).href;
          continue;
        }
        res = r.res;
        break;
      }
    } catch (e) {
      return finish(e);
    }
    if (!res) return finish(biliError(0, '重定向次数过多'));

    const status = res.statusCode || 0;
    if (status === 403 || status === 401) {
      res.resume();
      return finish(biliError(-403, 'CDN 拒绝下载：链接可能已过期，重新解析一次'));
    }
    if (status === 416) {
      // 已经下完了（.part 长度 == 文件长度）
      res.resume();
      return finish(null, { bytes: existing, total: existing });
    }
    if (status >= 400) {
      res.resume();
      return finish(biliError(-status, `下载失败：HTTP ${status}`));
    }

    let start = 0;
    let total = 0;
    const cr = res.headers['content-range'];
    const cl = Number(res.headers['content-length']) || 0;
    if (status === 206) {
      start = existing;
      const m = /\/(\d+)\s*$/.exec(cr || '');
      total = m ? Number(m[1]) : existing + cl;
    } else {
      // 服务器不支持 Range：从头来，把 .part 截断
      start = 0;
      total = cl;
    }

    const ws = fs.createWriteStream(partPath, { flags: start > 0 ? 'a' : 'w' });
    let received = start;
    let lastEmit = 0;
    const emit = (force) => {
      const now = Date.now();
      if (!force && now - lastEmit < 200) return;
      lastEmit = now;
      onProgress({ received, total });
    };
    emit(true);

    registerCancel(() => {
      try { res.destroy(); } catch { /* noop */ }
      try { ws.destroy(); } catch { /* noop */ }
      finish(biliError(0, '已取消'));
    });

    res.on('data', (chunk) => {
      received += chunk.length;
      emit(false);
    });
    res.on('error', (e) => finish(biliError(0, e.message || String(e))));
    ws.on('error', (e) => finish(biliError(0, `写入临时文件失败：${e.message}`)));
    ws.on('finish', () => {
      emit(true);
      if (total > 0 && received !== total) {
        return finish(biliError(0, '下载不完整（可能与 CDN 的连接被中断），重试会从断点继续'));
      }
      finish(null, { bytes: received, total });
    });
    res.pipe(ws);
  });
}

function sendProgress(win, payload) {
  try {
    if (win && !win.isDestroyed()) win.webContents.send('penmods:bili-progress', payload);
  } catch {
    /* 窗口没了就算了 */
  }
}

/**
 * 启动一个下载任务（立即返回，进度用事件推）。
 * - 带 `track`：只下这一条轨（1080P DASH 用；渲染层随后自己调 merge）
 * - 不带 `track`：durl 直接下一个 mp4
 */
async function startDownload(win, params) {
  const { taskId, bvid, cid, qn, track, trackId, dir, fileName, sessdata } = params || {};
  if (!taskId) throw biliError(0, '缺少任务号');
  if (!bvid || !cid) throw biliError(0, '缺少视频号或分P信息');
  if (!dir || !path.isAbsolute(dir)) throw biliError(0, '保存目录不合法');

  const key = cacheKeyOf({ bvid, cid, qn });
  let play = playCache.get(key);
  if (!play || play.expires < Date.now()) play = await resolvePlay({ bvid, cid, qn, sessdata });

  /** 每段是一组候选地址（主源 + 备用源），下不动就换下一个 */
  let segments = [];
  if (track === 'video' || track === 'audio') {
    const list = play.tracks ? play.tracks[track] || [] : [];
    const picked = trackId ? list.find((t) => t.id === Number(trackId)) : list[0];
    if (!picked || !picked.urls || !picked.urls.length) {
      throw biliError(0, '这条轨道没有拿到下载地址，重新解析一次试试');
    }
    segments = [picked.urls];
  } else {
    if (play.mode !== 'durl' || !play.segments || !play.segments.length) {
      throw biliError(0, '这个画质是音视频分离的，需要分轨下载后合并');
    }
    segments = play.segments;
  }

  await fsp.mkdir(dir, { recursive: true });
  const free = await freeBytes(dir);
  if (free !== null && play.size > 0 && play.size > free) {
    throw biliError(0, `磁盘空间不足：需要约 ${mb(play.size)}，这个盘只剩 ${mb(free)}`);
  }

  const wanted = String(fileName || '').trim() || `${bvid}.mp4`;
  const finalName =
    track === 'video' || track === 'audio'
      ? wanted.replace(/\.mp4$/i, '') + `.${track}.m4s`
      : wanted;
  const target = await uniquePath(path.join(dir, finalName));

  const part = partPathOf(taskId);
  await fsp.mkdir(path.dirname(part), { recursive: true });

  let cancelled = false;
  const cancels = [];
  tasks.set(taskId, {
    cancel() {
      cancelled = true;
      for (const fn of cancels) {
        try { fn(); } catch { /* noop */ }
      }
    },
  });

  const emit = (payload) => sendProgress(win, { taskId, received: 0, total: 0, pct: 0, ...payload });

  // 后台跑，立刻返回
  (async () => {
    try {
      emit({ phase: 'downloading', received: 0, total: play.size || 0, pct: 0 });
      let lastTotal = 0;
      const onProgress = ({ received, total }) => {
        if (total > 0) lastTotal = total;
        emit({
          phase: 'downloading',
          received,
          total: lastTotal,
          pct: lastTotal > 0 ? Math.min(100, Math.round((received / lastTotal) * 100)) : 0,
        });
      };

      for (const candidates of segments) {
        let lastErr = null;
        let done = false;
        for (const u of candidates) {
          if (cancelled) throw biliError(0, '已取消');
          try {
            const r = await downloadOne(u, part, {
              onProgress,
              registerCancel: (fn) => cancels.push(fn),
            });
            lastTotal = r.total || lastTotal;
            done = true;
            break;
          } catch (e) {
            lastErr = e; // 换备用源继续：.part 已经写下的部分会被 Range 续上
          }
        }
        if (!done) throw lastErr || biliError(0, '所有备用地址都下不动，稍后再试');
      }

      // 临时文件 → 目标目录（跨盘时 rename 会 EXDEV，退回 copy + unlink）
      try {
        await fsp.rename(part, target);
      } catch (e) {
        if (e && e.code === 'EXDEV') {
          await fsp.copyFile(part, target);
          await fsp.unlink(part).catch(() => {});
        } else {
          throw e;
        }
      }

      const size = (await fsp.stat(target)).size;
      emit({
        phase: 'done',
        received: size,
        total: size,
        pct: 100,
        path: target,
      });
    } catch (e) {
      await fsp.unlink(part).catch(() => {});
      if (cancelled) {
        emit({ phase: 'cancelled', received: 0, total: 0, pct: 0, error: '已取消' });
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        emit({ phase: 'failed', received: 0, total: 0, pct: 0, error: msg });
      }
    } finally {
      tasks.delete(taskId);
    }
  })();

  return { taskId, path: target };
}

// ───────────────────────── ffmpeg ─────────────────────────

let ffmpegProbe = { at: 0, value: null };

/** 探测系统里的 ffmpeg（不内置：安装包刚瘦下来 20MB，不能再塞回去） */
function probeFfmpeg(force = false) {
  const now = Date.now();
  if (!force && ffmpegProbe.value && now - ffmpegProbe.at < 5000) return ffmpegProbe.value;
  const finder = process.platform === 'win32' ? 'where' : 'which';
  let found = '';
  try {
    const r = spawnSync(finder, ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0 && r.stdout) {
      found = String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
    }
  } catch {
    found = '';
  }
  if (!found) {
    const guesses =
      process.platform === 'win32'
        ? ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe']
        : ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'];
    found = guesses.find((p) => fs.existsSync(p)) || '';
  }
  let value = { found: false };
  if (found) {
    let version = '';
    try {
      const v = spawnSync(found, ['-version'], { encoding: 'utf8', windowsHide: true });
      version = String(v.stdout || '').split('\n')[0].trim();
    } catch {
      /* 探测版本失败不算致命 */
    }
    value = { found: true, path: found, version };
  }
  ffmpegProbe = { at: now, value };
  return value;
}

function runFfmpeg(bin, args, timeout = 10 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* noop */ }
      reject(biliError(0, 'ffmpeg 合并超时'));
    }, timeout);
    child.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(biliError(0, `ffmpeg 启动失败：${e.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ code, stderr });
      reject(biliError(0, `ffmpeg 合并失败（退出码 ${code}）：${stderr.split('\n').slice(-3).join(' ')}`));
    });
  });
}

// ═════════════════════════ 发现 / 搜索 / 相关推荐 / 播放流 ═════════════════════════

/** 原生播放（<video>）最高支持到 720P：1080P 是 DASH 双轨，需要下载后合并 */
const ANONYMOUS_PLAY_MAX_QN = 64;

/** WBI 签名用的乱序表（B站 前端公开常量） */
const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
  14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21,
  56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

function md5Hex(text) {
  return crypto.createHash('md5').update(text).digest('hex');
}

/** 去掉搜索结果里高亮的 <em> 标签与常见实体 */
function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

/** 时长：数字（秒）或 `12:34` / `1:02:03` → 秒 */
function parseDurationSec(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.max(0, Math.round(val));
  const text = String(val || '').trim();
  if (!text) return 0;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text));
  const parts = text.split(':').map((n) => Number(n) || 0);
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

/** 播放量：数字或「1.2万」「3.4亿」→ 数字 */
function parseCount(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const text = String(val ?? '').trim();
  if (!text) return 0;
  const n = parseFloat(text);
  if (!Number.isFinite(n)) return 0;
  if (/亿/.test(text)) return Math.round(n * 1e8);
  if (/万/.test(text)) return Math.round(n * 1e4);
  return Math.round(n);
}

/** 热门 / 搜索 / 相关推荐三种接口的条目统一成一种结构（与渲染层 BiliFeedItem 对应） */
function normalizeFeedItem(raw) {
  const owner = raw && raw.owner ? raw.owner : {};
  const stat = raw && raw.stat ? raw.stat : {};
  const reason = raw && raw.rcmd_reason ? raw.rcmd_reason.content || '' : '';
  return {
    bvid: String((raw && raw.bvid) || ''),
    cid: Number(raw && raw.cid) || 0,
    title: stripHtml(raw && raw.title),
    pic: httpsPic(String((raw && (raw.pic || raw.cover)) || '')),
    ownerName: String(owner.name || (raw && (raw.author || raw.upname)) || ''),
    duration: parseDurationSec(raw && raw.duration),
    play: parseCount(stat.view ?? (raw && (raw.play ?? raw.view)) ?? 0),
    danmaku: parseCount(stat.danmaku ?? (raw && (raw.danmaku ?? raw.video_review)) ?? 0),
    pubdate: Number((raw && (raw.pubdate || raw.senddate)) || 0),
    reason: String(reason || ''),
    desc: stripHtml(raw && (raw.desc || raw.description || '')),
  };
}

let wbiCache = { mixin: '', at: 0 };

/** 取 WBI 签名密钥：未登录时 nav 可能返回 -101，但 data.wbi_img 仍然有效，所以不走 fetchJson */
async function getWbiMixinKey(force = false) {
  if (!force && wbiCache.mixin && Date.now() - wbiCache.at < 50 * 60 * 1000) return wbiCache.mixin;
  const text = await getText(`${BILI_API}/x/web-interface/nav`);
  let json = null;
  try { json = JSON.parse(text); } catch { /* 下面统一报错 */ }
  const img = json && json.data && json.data.wbi_img ? json.data.wbi_img : null;
  const pick = (u) => String(u || '').split('/').pop().split('.')[0];
  const raw = pick(img && img.img_url) + pick(img && img.sub_url);
  if (raw.length < 32) throw biliError(0, '拿不到 B站签名密钥，稍后再试');
  const mixin = WBI_MIXIN_TAB.map((n) => raw[n]).join('').slice(0, 32);
  wbiCache = { mixin, at: Date.now() };
  return mixin;
}

function signWbi(params, mixinKey) {
  const query = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]).replace(/[!'()*]/g, ''))}`)
    .join('&');
  return `${query}&w_rid=${md5Hex(query + mixinKey)}`;
}

/** 热门推荐流（首页「发现」） */
async function fetchPopular(pn = 1, ps = 24) {
  const page = Math.min(20, Math.max(1, Number(pn) || 1));
  const size = Math.min(40, Math.max(6, Number(ps) || 24));
  const data = await fetchJson(`${BILI_API}/x/web-interface/popular?ps=${size}&pn=${page}`);
  const list = Array.isArray(data && data.list) ? data.list : [];
  return {
    items: list.map(normalizeFeedItem).filter((x) => x.bvid),
    page,
    hasMore: !(data && data.no_more === true) && list.length > 0,
  };
}

/** 视频搜索（B站 搜索接口需要 WBI 签名） */
async function fetchSearch(keyword, page = 1) {
  const kw = String(keyword || '').trim();
  if (!kw) throw biliError(0, '请输入要搜索的内容');
  const mixin = await getWbiMixinKey();
  const params = {
    search_type: 'video',
    keyword: kw,
    page: Math.min(50, Math.max(1, Number(page) || 1)),
    page_size: 24,
    wts: Math.floor(Date.now() / 1000),
  };
  let data;
  try {
    data = await fetchJson(`${BILI_API}/x/web-interface/search/type?${signWbi(params, mixin)}`);
  } catch (e) {
    // 签名过期或被风控：强制刷新一次密钥再试
    const code = (e && e.biliCode) || 0;
    if (code !== -403 && code !== -352) throw e;
    const fresh = await getWbiMixinKey(true);
    params.wts = Math.floor(Date.now() / 1000);
    data = await fetchJson(`${BILI_API}/x/web-interface/search/type?${signWbi(params, fresh)}`);
  }
  const list = Array.isArray(data && data.result) ? data.result : [];
  const numPages = Number(data && data.numPages) || 1;
  const cur = Number(data && data.page) || params.page;
  return {
    items: list.filter((x) => x && x.bvid).map(normalizeFeedItem),
    page: cur,
    numPages,
    hasMore: cur < numPages,
  };
}

/** 相关推荐（播放页「接下来」） */
async function fetchRelated(bvid) {
  const id = String(bvid || '').trim();
  if (!/^BV[0-9A-Za-z]{10}$/i.test(id)) throw biliError(0, '视频号不合法');
  const data = await fetchJson(`${BILI_API}/x/web-interface/archive/related?bvid=${encodeURIComponent(id)}`);
  const list = Array.isArray(data) ? data : [];
  return {
    items: list
      .map(normalizeFeedItem)
      .filter((x) => x.bvid && x.bvid.toLowerCase() !== id.toLowerCase())
      .slice(0, 16),
  };
}

/** 热搜词（搜索框下方的快捷词）；拿不到就返回空数组，由页面用默认词兜底 */
async function fetchHotwords(limit = 10) {
  try {
    const text = await getText('https://s.search.bilibili.com/main/hotword');
    const json = JSON.parse(text);
    const list = Array.isArray(json && json.list) ? json.list : [];
    return list
      .slice(0, limit)
      .map((x) => ({
        keyword: String((x && (x.keyword || x.show_name)) || '').trim(),
        show: String((x && (x.show_name || x.keyword)) || '').trim(),
      }))
      .filter((x) => x.keyword);
  } catch {
    return [];
  }
}

// ── 回环媒体流：把 B站 CDN（需要固定 Referer + 分片）代理给 <video>，支持 Range 拖动 ──
// 安全约束：只监听 127.0.0.1 随机端口；ticket 随机 36 位十六进制、45 分钟过期；
// 只能播放「刚由 playurl 解析出的那条直链」，不接受外部传入 URL。

const STREAM_TTL = 45 * 60 * 1000;
const STREAM_MAX_TICKETS = 24;
const streamTickets = new Map(); // ticket -> { play, expires }

function pruneStreams() {
  const now = Date.now();
  for (const [k, v] of streamTickets) if (v.expires < now) streamTickets.delete(k);
  // Map 按插入顺序迭代：太多时淘汰最早的，避免长时间运行无限增长
  while (streamTickets.size > STREAM_MAX_TICKETS) {
    const first = streamTickets.keys().next().value;
    if (first === undefined) break;
    streamTickets.delete(first);
  }
}

function followUpstream(url, range, hops = 0) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = assertHttps(url); } catch (e) { return reject(e); }
    const headers = { ...BILI_HEADERS, ...(range ? { Range: range } : {}) };
    const req = https.get(target, { headers }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && hops < MAX_REDIRECTS) {
        res.resume();
        resolve(followUpstream(new URL(res.headers.location, target).href, range, hops + 1));
        return;
      }
      resolve({ req, res });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('CDN 连接超时')));
  });
}

/**
 * 由本地服务（server.cjs）在 `/api/bili-stream` 路由上调用，与页面同源：
 * Chromium 的媒体加载安全检查只放行同源或安全上下文里的媒体地址，另开端口会被拒。
 */
async function handleStreamRequest(req, res) {
  const send = (status, text) => {
    if (res.headersSent) {
      try { res.end(); } catch { /* noop */ }
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'method not allowed');
  let ticket = '';
  try {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname !== '/api/bili-stream') return send(404, 'not found');
    ticket = u.searchParams.get('k') || '';
  } catch {
    return send(400, 'bad request');
  }
  const entry = streamTickets.get(ticket);
  if (!entry || entry.expires < Date.now()) {
    if (entry) streamTickets.delete(ticket);
    return send(404, 'stream expired');
  }
  const segments = entry.play && entry.play.segments;
  if (!Array.isArray(segments) || segments.length !== 1 || !segments[0].length) {
    return send(409, 'not-playable');
  }
  let upstream = null;
  for (const candidate of segments[0]) {
    try {
      const r = await followUpstream(candidate, req.headers.range || '');
      if ((r.res.statusCode || 0) < 400) {
        upstream = r;
        break;
      }
      r.res.resume();
      try { r.req.destroy(); } catch { /* noop */ }
    } catch {
      /* 换下一条备用源 */
    }
  }
  if (!upstream) return send(502, 'cdn unreachable');
  const { req: upReq, res: upRes } = upstream;
  const status = upRes.statusCode || 200;
  const headers = { 'Cache-Control': 'no-store' };
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    if (upRes.headers[name]) headers[name] = upRes.headers[name];
  }
  if (!headers['content-type']) headers['content-type'] = 'video/mp4';
  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    upRes.resume();
    res.end();
    return;
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try { upRes.destroy(); } catch { /* noop */ }
    try { upReq.destroy(); } catch { /* noop */ }
  };
  res.on('close', cleanup);
  upRes.on('error', () => { try { res.destroy(); } catch { /* noop */ } });
  upRes.pipe(res);
}

function closeMediaServer() {
  streamTickets.clear();
}

async function createStreamTicket({ bvid, cid, qn, sessdata }) {
  if (!bvid || !cid) throw biliError(0, '缺少视频号或分P信息');
  const quality = Number(qn) || 64;
  if (quality > ANONYMOUS_PLAY_MAX_QN) {
    throw biliError(-403, '网页播放器最高支持 720P，1080P 请下载后观看');
  }
  const play = await resolvePlay({ bvid, cid, qn: quality, sessdata });
  pruneStreams();
  const ticket = crypto.randomBytes(18).toString('hex');
  streamTickets.set(ticket, { play, expires: Date.now() + STREAM_TTL });
  const playable = play.mode === 'durl' && Array.isArray(play.segments) && play.segments.length === 1;
  return {
    url: playable ? `/api/bili-stream?k=${ticket}` : '',
    mode: play.mode,
    quality: play.quality,
    accept: play.accept,
    size: play.size,
    segments: Array.isArray(play.segments) ? play.segments.length : 0,
    playable,
  };
}

// ───────────────────────── IPC ─────────────────────────

function registerBiliIpc(getWindow) {
  ipcMain.handle('penmods:bili-info', async (_e, { input } = {}) => {
    return fetchVideoInfo(input);
  });

  ipcMain.handle('penmods:bili-playurl', async (_e, { bvid, cid, qn, sessdata } = {}) => {
    if (!bvid || !cid) throw biliError(0, '缺少视频号或分P信息');
    const play = await resolvePlay({ bvid, cid, qn, sessdata });
    return publicPlay(play);
  });

  ipcMain.handle('penmods:bili-download', async (_e, params) => {
    return startDownload(getWindow(), params || {});
  });

  ipcMain.handle('penmods:bili-cancel', async (_e, { taskId } = {}) => {
    const t = tasks.get(taskId);
    if (t) t.cancel();
    return { ok: true };
  });

  ipcMain.handle('penmods:bili-list', async (_e, { dir } = {}) => {
    if (!dir || !path.isAbsolute(dir)) return [];
    let names = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      return [];
    }
    const items = [];
    for (const name of names) {
      const full = path.join(dir, name);
      try {
        const st = await fsp.stat(full);
        if (!st.isFile()) continue;
        items.push({ name, path: full, size: st.size, mtime: st.mtimeMs });
      } catch {
        /* 文件刚被删掉之类，跳过 */
      }
    }
    items.sort((a, b) => b.mtime - a.mtime);
    return items;
  });

  ipcMain.handle('penmods:bili-delete', async (_e, { path: target } = {}) => {
    if (!target || !path.isAbsolute(target)) throw biliError(0, '文件路径不合法');
    await fsp.unlink(target);
    return { ok: true };
  });

  ipcMain.handle('penmods:bili-reveal', async (_e, { path: target } = {}) => {
    if (!target || !path.isAbsolute(target)) throw biliError(0, '文件路径不合法');
    shell.showItemInFolder(target);
  });

  ipcMain.handle('penmods:bili-pick-dir', async () => {
    const win = getWindow();
    const r = await dialog.showOpenDialog(win || undefined, {
      title: '选择视频保存目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0];
  });

  // 默认保存目录：用户的「下载」目录下再建一层，别把下载文件夹堆满
  ipcMain.handle('penmods:bili-default-dir', async () => {
    let base = '';
    try {
      base = app.getPath('downloads');
    } catch {
      base = app.getPath('home');
    }
    return path.join(base, 'PenMods视频');
  });

  ipcMain.handle('penmods:bili-ffmpeg', async () => probeFfmpeg(true));

  ipcMain.handle('penmods:bili-merge', async (_e, { videoPath, audioPath, outPath } = {}) => {
    if (!videoPath || !audioPath || !outPath) throw biliError(0, '合并参数不完整');
    if (![videoPath, audioPath, outPath].every((p) => typeof p === 'string' && path.isAbsolute(p))) {
      throw biliError(0, '合并参数不合法');
    }
    const ff = probeFfmpeg();
    if (!ff.found) {
      // 不静默丢文件：两条轨都留着，由 UI 告诉用户「没合并」
      return { path: null, merged: false, reason: 'no-ffmpeg' };
    }
    const target = await uniquePath(outPath);
    await runFfmpeg(ff.path, ['-y', '-i', videoPath, '-i', audioPath, '-c', 'copy', target]);
    // 合并成功才删两条临时轨
    await fsp.unlink(videoPath).catch(() => {});
    await fsp.unlink(audioPath).catch(() => {});
    return { path: target, merged: true };
  });

  ipcMain.handle('penmods:bili-read', async (_e, { path: target, offset, length } = {}) => {
    if (!target || !path.isAbsolute(target)) throw biliError(0, '文件路径不合法');
    const off = Math.max(0, Number(offset) || 0);
    const len = Math.min(MAX_READ_BYTES, Math.max(0, Number(length) || 0));
    if (!len) return new Uint8Array(0);
    const fh = await fsp.open(target, 'r');
    try {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, off);
      return new Uint8Array(buf.subarray(0, bytesRead));
    } finally {
      await fh.close().catch(() => {});
    }
  });

  /**
   * 从内嵌 B站 浏览器的会话里取 SESSDATA。
   * 只读 cookies、不写任何东西；取不到就返回空串，页面的「需要登录」提示照旧生效。
   */
  ipcMain.handle('penmods:bili-session-cookie', async () => {
    try {
      const ses = session.fromPartition(BILI_SESSION_PARTITION);
      const list = await ses.cookies.get({ name: 'SESSDATA' });
      const hit = list.find((c) => c && c.value) || null;
      return {
        sessdata: hit ? hit.value : '',
        expires: hit && hit.expirationDate ? Math.round(hit.expirationDate * 1000) : 0,
      };
    } catch {
      return { sessdata: '', expires: 0 };
    }
  });

  // ── 发现 / 搜索 / 相关推荐 / 热搜词 / 原生播放流 ──
  ipcMain.handle('penmods:bili-feed', async (_e, { pn, ps } = {}) => fetchPopular(pn, ps));

  ipcMain.handle('penmods:bili-search', async (_e, { keyword, page } = {}) => fetchSearch(keyword, page));

  ipcMain.handle('penmods:bili-related', async (_e, { bvid } = {}) => fetchRelated(bvid));

  ipcMain.handle('penmods:bili-hotwords', async () => ({ items: await fetchHotwords() }));

  ipcMain.handle('penmods:bili-stream', async (_e, params = {}) => createStreamTicket(params));
}

module.exports = { registerBiliIpc, handleStreamRequest, closeMediaServer, BILI_HEADERS };
