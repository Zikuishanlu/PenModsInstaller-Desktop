/**
 * 冒烟测试：不需要词典笔、不需要联网也能跑。
 *
 *   node --experimental-transform-types tests/smoke.mjs
 *   npm run smoke
 *
 * 分四段：
 *   1. 业务逻辑（路径安全、ZIP 解析、GitHub 错误映射、脚本生成、PTY 会话）
 *   2. 插件安装链路（mock 设备：ADB shell 模式 / SFTP 模式）
 *   3. 一键安装主流程（mock 设备：推送、脚本步骤、失败中止）
 *   4. 本地服务 HTTP（需要先 `npm run build` 产出 dist；没有就跳过）
 *
 * 为什么不用 vitest：仓库里没有装 vitest，CI 也不跑测试；这套只用 Node 自带能力，
 * 装上依赖就能直接跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const tmpLib = path.join(appRoot, '.smoke-lib');
// 上面几段会用假 fetch 打桩，这里先留一份真的给服务端测试用
const realFetch = globalThis.fetch;

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond, detail: String(detail || '') });
};
const section = (title) => results.push({ section: title });
async function attempt(name, fn) {
  try {
    const r = await fn();
    ok(name, r === true, r === true ? '' : r);
  } catch (e) {
    ok(name, false, 'throw: ' + (e && e.message));
  }
}

// ── 准备：把 src/lib 复制一份，给相对 import 补上 .ts 后缀（Node 的类型擦除要求显式扩展名）──
function prepareLibCopy() {
  const src = path.join(appRoot, 'src', 'lib');
  fs.rmSync(tmpLib, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmpLib, 'lib'), { recursive: true });
  for (const name of fs.readdirSync(src)) {
    if (!name.endsWith('.ts')) continue;
    const text = fs
      .readFileSync(path.join(src, name), 'utf8')
      .replace(/from '(\.\/[A-Za-z0-9_-]+)'/g, "from '$1.ts'");
    fs.writeFileSync(path.join(tmpLib, 'lib', name), text);
  }
}
prepareLibCopy();

const libPath = (name) => pathToFileURL(path.join(tmpLib, 'lib', name + '.ts')).href;
const pi = await import(libPath('plugin-install'));
const filesLib = await import(libPath('files'));
const gh = await import(libPath('github'));
const stepsLib = await import(libPath('steps'));
const updatesLib = await import(libPath('updates'));
const installerLib = await import(libPath('installer'));

// 渲染层用 localStorage 存 token/owner；Node 下给个替身
if (!globalThis.localStorage) {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    clear: () => mem.clear(),
  };
}

// ═══════════════ 1. 业务逻辑 ═══════════════
section('1. 业务逻辑');

await attempt('插件名净化：拦截命令注入', () => {
  const got = pi.sanitizePluginName('a";reboot;#');
  return /^[A-Za-z0-9._-]+$/.test(got) && !got.includes(';') ? true : got;
});
await attempt('插件名净化：拦截 ..（目录逃逸）', () => pi.sanitizePluginName('../..') === '');
await attempt('插件名净化：保留中文与数字', () => pi.sanitizePluginName('电子书阅读器 v1.4.0') === '电子书阅读器_v1.4.0');
await attempt('safeJoin 拒绝 ../ 穿越', () => {
  try { pi.safeJoin('/base', '../../etc/passwd'); return '没有抛错'; }
  catch (e) { return /非法路径/.test(e.message) ? true : e.message; }
});
await attempt('safeJoin 拒绝绝对路径', () => {
  try { pi.safeJoin('/base', '/etc/passwd'); return '没有抛错'; } catch { return true; }
});
await attempt('safeJoin 正常拼接', () => pi.safeJoin('/base', 'a/b.js') === '/base/a/b.js');
await attempt('pickMetadata 跳过源码目录、取层级最浅', () => pi.pickMetadata(['p/源码/metadata.json', 'p/metadata.json']) === 'p/metadata.json');
await attempt('resolveName 优先 metadata.icon 里的 plugins/<名>', () => pi.resolveName({ icon: 'x/plugins/MyPlug/icon.png' }, '/tmp/zz') === 'MyPlug');
await attempt('ZIP 条目名兼容 GBK', () => pi.decodeZipName(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])) === '中文');

await attempt('ZIP 解析：丢弃 ../ 与绝对路径并告警', async () => {
  const entry = () => ({ dir: false, async: async () => new Uint8Array([1]) });
  const fake = {
    files: {
      'CA.zip': entry(), 'libPenMods.so': entry(), 'patch.sh': entry(),
      'misc/init.sh': entry(), 'misc/patchelf': entry(),
      'misc/libm.so': entry(), 'misc/libcrypt.so': entry(), 'misc/libstdc++.so': entry(),
      'Rime/default.yaml': entry(), '../../evil.sh': entry(), '/etc/passwd': entry(),
    },
  };
  const r = await filesLib.getInstallFilesFromZip(fake);
  const paths = r.files.map((f) => f.remotePath);
  if (paths.some((p) => p.includes('evil') || p === '/etc/passwd')) return '没有拦住可疑路径: ' + paths.join(',');
  if (!r.warnings.some((w) => w.includes('可疑路径'))) return '没有告警';
  // Rime 从 1.1.4 起不再随安装器分发，自定义包里的 Rime/ 目录按普通文件落到 Mod 目录
  const rime = r.files.find((f) => f.name === 'default.yaml');
  if (!rime || rime.remotePath !== '/userdata/PenMods/Rime/default.yaml') return 'Rime 映射错: ' + (rime && rime.remotePath);
  return r.files.find((f) => f.name === 'patch.sh').executable ? true : 'patch.sh 未标记可执行';
});

await attempt('GitHub：403 限流给填 Token 的提示', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'API rate limit exceeded' }), { status: 403 });
  try { await gh.ghGet('/x'); return '没有抛错'; }
  catch (e) { return /限流/.test(e.message) ? true : e.message; }
});
await attempt('GitHub：404 提示未找到', async () => {
  globalThis.fetch = async () => new Response('{}', { status: 404 });
  try { await gh.ghGet('/x'); return '没有抛错'; }
  catch (e) { return /未找到/.test(e.message) ? true : e.message; }
});
await attempt('GitHub：网络异常给中文错误', async () => {
  globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
  try { await gh.ghGet('/x'); return '没有抛错'; }
  catch (e) { return /无法连接 GitHub/.test(e.message) ? true : e.message; }
});
await attempt('GitHub：token 头带上、JSON 正常解析', async () => {
  let seen = '';
  gh.setToken('tok-1');
  globalThis.fetch = async (_u, o) => {
    seen = String((o && o.headers && o.headers['x-gh-token']) || '');
    return new Response(JSON.stringify({ full_name: 'a/b' }), { status: 200 });
  };
  const data = await gh.ghGet('/repos/a/b');
  gh.setToken('');
  return data.full_name === 'a/b' && seen === 'tok-1' ? true : `data=${JSON.stringify(data)} token=${seen}`;
});

await attempt('版本比较：新旧/相同/补零', () => {
  if (updatesLib.compareVersions('1.0.1', '1.0.0') <= 0) return '1.0.1 应比 1.0.0 新';
  if (updatesLib.compareVersions('1.0.0', '1.0.1') >= 0) return '1.0.0 应比 1.0.1 旧';
  if (updatesLib.compareVersions('1.2', '1.2.0') !== 0) return '1.2 应等于 1.2.0';
  if (updatesLib.compareVersions('v2.0.0', '1.9.9') <= 0) return 'v 前缀应被忽略';
  return true;
});

await attempt('更新判定：有新版本时给下载页', () => {
  const r = updatesLib.evaluateRelease('1.0.0', {
    tag_name: 'v1.0.1',
    html_url: 'https://github.com/x/y/releases/tag/v1.0.1',
    body: '  - 修了个 bug\n',
    published_at: '2026-11-01T00:00:00Z',
  });
  if (!r.hasUpdate) return '没识别出新版本';
  if (r.latest !== '1.0.1') return 'latest=' + r.latest;
  if (!r.url.includes('/releases/tag/')) return 'url=' + r.url;
  if (r.notes !== '- 修了个 bug') return 'notes=' + JSON.stringify(r.notes);
  return true;
});

await attempt('更新判定：同一个版本不算更新', () => {
  const r = updatesLib.evaluateRelease('1.0.0', { tag_name: 'v1.0.0', html_url: 'u' });
  return !r.hasUpdate ? true : '误报有新版本';
});

await attempt('安装步骤表顺序完整', () => {
  const titles = stepsLib.STEP_ORDER.map((s) => s.title).join('|');
  const missing = ['连接设备', '安装', '完成'].filter((k) => !titles.includes(k));
  if (missing.length) return '缺少 ' + missing.join(',') + ' → ' + titles;
  const orders = stepsLib.STEP_ORDER.map((s) => s.order);
  return orders.every((v, i) => i === 0 || orders[i - 1] <= v) ? true : 'order 不单调';
});

/** 假 PTY：收到命令就回哨兵退出码，codes 依次出队 */
function makePty(codes = []) {
  let ctrl;
  const out = new ReadableStream({ start(c) { ctrl = c; } });
  const te = new TextEncoder();
  const td = new TextDecoder();
  const received = [];
  const input = {
    getWriter() {
      return {
        async write(bytes) {
          const text = td.decode(bytes);
          received.push(text);
          const m = /__PM_RC_[a-z0-9]+__/.exec(text);
          if (!m) return;
          const code = codes.length ? codes.shift() : 0;
          setTimeout(() => ctrl.enqueue(te.encode(m[0] + ':' + code + '\r\n')), 5);
        },
        releaseLock() {},
        close() {},
      };
    },
  };
  return { output: out, input, exited: Promise.resolve(), received };
}

await attempt('PTY 会话：取到退出码 0 并回调输出', async () => {
  const pty = makePty([0]);
  const s = new installerLib.PtySession(pty);
  const lines = [];
  const r = await s.run('echo hi', 3000, (l) => lines.push(l));
  return r.code === 0 ? true : 'code=' + r.code;
});
await attempt('PTY 会话：取到失败退出码 2', async () => {
  const r = await new installerLib.PtySession(makePty([2])).run('false', 3000);
  return r.code === 2 ? true : 'code=' + r.code;
});
await attempt('PTY 会话：超时抛错而不是永久挂住', async () => {
  const silent = makePty([]);
  // 不喂任何输出
  silent.input.getWriter = () => ({ write: async () => {}, releaseLock() {} });
  try { await new installerLib.PtySession(silent).run('sleep 999', 700); return '没有超时'; }
  catch (e) { return /命令执行超时/.test(e.message) ? true : e.message; }
});

// ═══════════════ 2. 插件安装链路（mock 设备）═══════════════
section('2. 插件安装（mock 设备）');

const enc = (s) => new TextEncoder().encode(s);
const makePkg = (name, fileList) => ({
  name,
  meta: { name },
  files: fileList.map((f) => ({ path: f.path, getData: async () => enc(f.body || 'x') })),
});
function makeDev(reply) {
  return {
    calls: [], pushes: [], mkdirs: [],
    async shellScript(cmd) { this.calls.push(cmd); return typeof reply === 'function' ? reply(cmd) : reply; },
    async shellCommand(cmd) { this.calls.push(cmd); return typeof reply === 'function' ? reply(cmd) : reply; },
    async pushFile(data, remotePath) { this.pushes.push({ size: data.length, remotePath }); },
    async readDir() { return []; },
    async mkdirp(p) { this.mkdirs.push(p); },
  };
}

await attempt('安装：目录名净化，恶意名字不进 shell', async () => {
  const dir = await pi.installPlugin(makeDev('__PM_UNZIP=0\n'), makePkg('a";reboot;#', [{ path: 'x' }]), () => {});
  return /^\/userdisk\/PenMods\/plugins\/[A-Za-z0-9._-]+$/.test(dir) ? true : dir;
});
await attempt('安装：只推一个 ZIP 而不是逐个文件', async () => {
  const dev = makeDev('__PM_UNZIP=0\n');
  await pi.installPlugin(dev, makePkg('P', [{ path: 'a' }, { path: 'b' }]), () => {});
  return dev.pushes.length === 1 && dev.pushes[0].remotePath.endsWith('__install.zip') ? true : JSON.stringify(dev.pushes);
});
await attempt('安装：unzip 失败（退出码 9）正确抛错', async () => {
  try {
    await pi.installPlugin(makeDev('cannot create directory: Permission denied\n__PM_UNZIP=9\n'), makePkg('X', [{ path: 'a' }]), () => {});
    return '没有抛错';
  } catch (e) { return /解压失败/.test(e.message) ? true : e.message; }
});
await attempt('安装：unzip 退出码 1（只有警告）不误报', async () => {
  try { await pi.installPlugin(makeDev('__PM_UNZIP=1\n'), makePkg('W', [{ path: 'a' }]), () => {}); return true; }
  catch (e) { return '误报: ' + e.message; }
});
await attempt('安装：包内 ../ 在推送前被拒绝', async () => {
  const dev = makeDev('__PM_UNZIP=0\n');
  try { await pi.installPlugin(dev, makePkg('S', [{ path: '../evil.sh' }]), () => {}); return '没有抛错'; }
  catch (e) { return /非法路径/.test(e.message) && dev.pushes.length === 0 ? true : e.message + ' pushes=' + dev.pushes.length; }
});
await attempt('SFTP 模式：不碰 device shell，按父→子建目录', async () => {
  const dev = makeDev('不应该被调用');
  dev.noShell = true;
  await pi.installPlugin(dev, makePkg('SshPlug', [{ path: 'metadata.json' }, { path: 'qml/main.qml' }, { path: 'qml/deep/a.qml' }]), () => {});
  if (dev.calls.length) return '调用了 shell: ' + JSON.stringify(dev.calls);
  const want = [
    '/userdisk/PenMods/plugins/SshPlug',
    '/userdisk/PenMods/plugins/SshPlug/qml',
    '/userdisk/PenMods/plugins/SshPlug/qml/deep',
  ];
  return JSON.stringify(dev.mkdirs) === JSON.stringify(want) ? true : JSON.stringify(dev.mkdirs);
});
await attempt('读已装版本：非法目录名不拼命令', async () => {
  const dev = makeDev('{}');
  const r = await pi.getInstalledPlugin(dev, '../../etc');
  return r === null && dev.calls.length === 0 ? true : `r=${r} calls=${dev.calls.length}`;
});
await attempt('读已装版本：目录名里的引号被转义', async () => {
  const dev = makeDev('{"version":"1.0.0"}');
  await pi.getInstalledPlugin(dev, "it's");
  return dev.calls.length === 1 && dev.calls[0].includes("'\\''") ? true : (dev.calls[0] || '没有调用');
});

// ═══════════════ 3. 一键安装主流程（mock 设备）═══════════════
section('3. 一键安装主流程（mock 设备）');

function makeAdb({ failPath = '', codes = [] } = {}) {
  const pty = makePty(codes);
  const adb = {
    pushes: [], mkdirs: [], ptyRef: pty,
    async mkdir(p) { this.mkdirs.push(p); },
    async pushFile(_d, remotePath) {
      if (failPath && remotePath.includes(failPath)) throw new Error('USB 连接中断');
      this.pushes.push(remotePath);
    },
    adbInstance: { subprocess: { noneProtocol: { pty: async () => pty } } },
  };
  return adb;
}
const INSTALL_FILES = [
  { name: 'CA.zip', remotePath: '/userdisk/CA.zip', data: new Uint8Array([1]) },
  { name: 'libPenMods.so', remotePath: '/userdata/PenMods/libPenMods.so', data: new Uint8Array([2]) },
  { name: 'patch.sh', remotePath: '/userdata/PenMods/patch.sh', data: new Uint8Array([3]) },
];

await attempt('正常安装：推送 → 脚本 → reboot → done', async () => {
  const adb = makeAdb();
  const states = [];
  await new installerLib.Installer(adb, (s) => states.push(s)).install({ mode: 'legacy', components: [], legacyFiles: INSTALL_FILES, certs: true });
  const last = states[states.length - 1];
  if (last.phase !== 'done') return '最后状态 ' + last.phase + ': ' + last.log.slice(-1)[0];
  if (adb.pushes.length !== 3) return '推送 ' + adb.pushes.length + ' 个';
  const cmds = adb.ptyRef.received.join('');
  if (!['auth', 'mount -o remount,rw /', 'unzip', 'chmod +x', 'init.sh', 'patch.sh'].every((k) => cmds.includes(k))) return '命令缺项: ' + cmds.slice(0, 120);
  return /reboot/.test(adb.ptyRef.received.at(-1)) ? true : '没有 reboot';
});
await attempt('推送失败：中止安装并报错，不跑脚本', async () => {
  const adb = makeAdb({ failPath: 'libPenMods.so' });
  const states = [];
  await new installerLib.Installer(adb, (s) => states.push(s)).install({ mode: 'legacy', components: [], legacyFiles: INSTALL_FILES, certs: true });
  const err = states.find((s) => s.phase === 'error');
  if (!err) return '没有 error 状态';
  if (states.some((s) => s.phase === 'done')) return '竟然报了 done';
  return adb.ptyRef.received.length === 0 ? true : '推送失败后仍执行了脚本';
});
await attempt('脚本步骤失败：报 error 并指名哪一步', async () => {
  const adb = makeAdb({ codes: [0, 0, 0, 0, 0, 1] });
  const states = [];
  await new installerLib.Installer(adb, (s) => states.push(s)).install({ mode: 'legacy', components: [], legacyFiles: INSTALL_FILES, certs: true });
  const err = states.find((s) => s.phase === 'error');
  if (!err || !/步骤失败/.test(err.log.at(-1))) return '没有步骤失败提示: ' + (err ? err.log.at(-1) : '无 error');
  // 有步骤失败时不应该再重启设备：半装状态下重启只会让用户更难恢复
  return /reboot/.test(adb.ptyRef.received.at(-1)) ? '失败后仍然重启了' : true;
});
await attempt('不装证书：不推 CA.zip、不跑证书步骤', async () => {
  const adb = makeAdb();
  const states = [];
  await new installerLib.Installer(adb, (s) => states.push(s)).install({ mode: 'legacy', components: [], legacyFiles: INSTALL_FILES, certs: false });
  if (adb.pushes.includes('/userdisk/CA.zip')) return '仍然推了 CA.zip';
  if (adb.ptyRef.received.join('').includes('unzip')) return '仍然跑了证书步骤';
  return states.at(-1).phase === 'done' ? true : '最后状态 ' + states.at(-1).phase;
});
await attempt('每步都有超时，patch.sh 给足 5 分钟', async () => {
  const src = fs.readFileSync(path.join(appRoot, 'src', 'lib', 'installer.ts'), 'utf8');
  const timeouts = [...src.matchAll(/,\s*(\d[\d_]{3,})\s*,\s*'/g)].map((m) => Number(m[1].replace(/_/g, '')));
  return timeouts.length >= 6 && Math.max(...timeouts) >= 300_000 ? true : timeouts.join(', ');
});


await attempt('在线组件：stage 组件并把描述文件一起推上去', async () => {
  const adb = makeAdb();
  const states = [];
  const comp = { id: 'player', name: '视频播放器', description: '', version: '1.0.6', size: 3, sha256: 'abc', md5: '', download: 'https://example.com/p.zip', note: '' };
  await new installerLib.Installer(adb, (s) => states.push(s)).install({
    mode: 'updater',
    components: [{ comp, data: new Uint8Array([1, 2, 3]), sha256: 'deadbeef' }],
    reboot: false,
  });
  const last = states[states.length - 1];
  if (last.phase !== 'done') return '最后状态 ' + last.phase + ': ' + last.log.slice(-1);
  const pushed = adb.pushes.join('\n');
  if (!pushed.includes('/userdisk/PenMods/stage/player-1.0.6/player.zip')) return '没推 zip: ' + pushed;
  if (!pushed.includes('/userdisk/PenMods/stage/player-1.0.6/player.json')) return '没推 descriptor';
  const cmds = adb.ptyRef.received.join('');
  if (!/penmods-update stage .*player\.json .*player\.zip/.test(cmds)) return '没有 stage 命令: ' + cmds.slice(0, 160);
  if (!cmds.includes('status')) return '没有读 status';
  return true;
});
await attempt('没有启动器时先跑完整包（bootstrap）', async () => {
  const adb = makeAdb();
  const states = [];
  await new installerLib.Installer(adb, (s) => states.push(s)).install({
    mode: 'updater',
    components: [],
    bootstrap: { name: 'update_v2.7.7.zip', data: new Uint8Array([9]) },
    reboot: false,
  });
  if (!adb.pushes.some((p) => p.includes('bootstrap/update_v2.7.7.zip'))) return '没推完整包: ' + adb.pushes.join(',');
  const cmds = adb.ptyRef.received.join('');
  return /unzip -oq "update_v2\.7\.7\.zip" && sh _do_update\.sh/.test(cmds) ? true : '没跑 _do_update.sh: ' + cmds.slice(0, 160);
});

// ═══════════════ 3.5 PenMods 在线组件 ═══════════════
section('3.5 PenMods 在线组件');

const penmodsLib = await import(libPath('penmods'));

await attempt('版本号比较', async () => {
  if (penmodsLib.compareVersion('2.7.7', '2.7.6') !== 1) return '2.7.7 vs 2.7.6';
  if (penmodsLib.compareVersion('1.0', '1.0.0') !== 0) return '缺位补 0';
  if (penmodsLib.compareVersion('1.9', '1.10') !== -1) return '数字比较';
  return true;
});

await attempt('解析组件清单：取最新版、跳过没有 sha256 的版本', async () => {
  const items = penmodsLib.parseCatalog({
    components: [
      { id: 'core', name: 'x', versions: [
        { version: [2, 7, 0], arch: 'aarch64', download: 'https://a/core-270.zip', sha256: 'a', size: 1 },
        { version: [2, 7, 7], arch: 'aarch64', download: 'https://a/core-277.zip', sha256: 'b', size: 5, health_protocol: 1 },
        { version: [2, 7, 8], arch: 'aarch64', download: 'https://a/core-278.zip', size: 5 },
      ] },
      { id: 'player', name: 'y', versions: [
        { version: [1, 0, 6], arch: 'aarch64', download: 'http://bad/p.zip', sha256: 'c' },
        { version: [1, 0, 5], arch: 'aarch64', download: 'https://a/p-105.zip', sha256: 'd' },
      ] },
      { id: 'mystery', name: 'z', versions: [
        { version: [0, 1], arch: 'aarch64', download: 'https://a/z.zip', sha256: 'e' },
      ] },
    ],
  });
  if (items.length !== 3) return '组件数 ' + items.length;
  const core = items.find((c) => c.id === 'core');
  if (core.version !== '2.7.7') return 'core 版本 ' + core.version;
  if (core.name !== 'PenMods 主程序') return 'core 名称 ' + core.name;
  if (core.required !== true) return 'core 没标必选';
  const player = items.find((c) => c.id === 'player');
  if (player.version !== '1.0.5') return 'http 版本没被排除: ' + player.version;
  if (items[0].id !== 'core') return '排序 ' + items.map((c) => c.id).join(',');
  return true;
});

await attempt('descriptor 带 sha256 / 模型 / 健康协议', async () => {
  const d = JSON.parse(penmodsLib.buildDescriptor(
    { id: 'core', version: '2.7.7', sha256: 'x', md5: 'm', download: 'https://a/c.zip', note: '', healthProtocol: 1 },
    'abc123',
    1024,
  ));
  if (d.id !== 'core' || d.version !== '2.7.7') return 'id/version';
  if (d.sha256 !== 'abc123' || d.size !== 1024) return 'sha256/size';
  if (d.model !== 'YDP02X' || d.arch !== 'aarch64') return 'model/arch';
  if (d.health_protocol !== 1) return 'health_protocol';
  if (d.md5 !== 'm') return 'md5';
  return true;
});

await attempt('手动文件识别：官方完整包 / 组件包 / 老式包 / .so / 无法识别', async () => {
  const JSZip = (await import('jszip')).default;
  const mk = async (name, entries) => {
    const zip = new JSZip();
    for (const e of entries) zip.file(e, 'x');
    const buf = await zip.generateAsync({ type: 'uint8array' });
    return new File([buf], name);
  };

  const upd = await penmodsLib.analyzeManualFile(await mk('update_v2.7.7.zip', ['_do_update.sh', 'core-package.zip']));
  if (upd.kind !== 'update') return 'update: ' + upd.kind;

  const comp = await penmodsLib.analyzeManualFile(await mk('ffmpegplayer-plugin.zip', ['FFmpegPlayer/libffmpegplayerplugin.so']));
  if (comp.kind !== 'component' || comp.componentId !== 'player') return 'component: ' + comp.kind + '/' + comp.componentId;

  const coreZip = await penmodsLib.analyzeManualFile(await mk('core_v2.7.7.zip', ['libPenMods.so', 'libPenModsResources.so']));
  if (coreZip.kind !== 'component' || coreZip.componentId !== 'core') return 'core: ' + coreZip.kind + '/' + coreZip.componentId;

  const legacy = await penmodsLib.analyzeManualFile(await mk('PenMods.zip', ['patch.sh', 'misc/init.sh', 'CA.zip']));
  if (legacy.kind !== 'legacy') return 'legacy: ' + legacy.kind;

  const so = await penmodsLib.analyzeManualFile(new File([new Uint8Array([1, 2])], 'libPenMods.so'));
  if (so.kind !== 'so') return 'so: ' + so.kind;

  const junk = await penmodsLib.analyzeManualFile(new File([new Uint8Array([1])], 'readme.txt'));
  if (junk.kind !== 'unknown') return 'unknown: ' + junk.kind;
  return true;
});

await attempt('下载地址的镜像回退', async () => {
  const gh = penmodsLib.candidateUrls('https://github.com/Lyrecoul/PenMods/releases/download/V2.7.0/ppocr-package.zip');
  if (gh.length < 2) return 'github 没有镜像候选: ' + gh.join(',');
  if (!gh.some((u) => u.startsWith('https://gh-proxy.com/'))) return '缺少 gh-proxy: ' + gh.join(',');
  const jsd = penmodsLib.candidateUrls('https://cdn.jsdelivr.net/gh/lyrecoul/penmods-ota@v2.7.7/core_v2.7.7.zip');
  if (!jsd.some((u) => u.includes('fastly.jsdelivr.net'))) return '缺少 fastly 源站: ' + jsd.join(',');
  if (!jsd.some((u) => u.includes('raw.githubusercontent.com/lyrecoul/penmods-ota/v2.7.7/core_v2.7.7.zip'))) {
    return 'jsDelivr 没有还原成 raw: ' + jsd.join(',');
  }
  const plain = penmodsLib.candidateUrls('https://example.com/a.zip');
  if (plain.length !== 1) return '非 GitHub 地址不该加镜像: ' + plain.join(',');
  return true;
});

await attempt('大小格式化', async () => {
  if (penmodsLib.formatSize(512) !== '512 B') return penmodsLib.formatSize(512);
  if (!/KB$/.test(penmodsLib.formatSize(2048))) return penmodsLib.formatSize(2048);
  return /MB$/.test(penmodsLib.formatSize(5 * 1024 * 1024)) ? true : 'MB';
});

// ═══════════════ 3.6 B站 视频模块（纯函数，不联网）═══════════════
section('3.6 B站 视频模块');

const biliLib = await import(libPath('bilibili'));

await attempt('输入解析：BV号 / 小写 bv / av号', () => {
  const a = biliLib.parseBiliInput('BV1GJ411x7h7');
  if (a.kind !== 'bvid' || a.bvid !== 'BV1GJ411x7h7') return 'BV: ' + JSON.stringify(a);
  const b = biliLib.parseBiliInput('bv1GJ411x7h7');
  if (b.kind !== 'bvid' || b.bvid !== 'BV1GJ411x7h7') return '小写 bv 没归一: ' + JSON.stringify(b);
  const c = biliLib.parseBiliInput('av80433022');
  if (c.kind !== 'av' || c.aid !== 80433022) return 'av: ' + JSON.stringify(c);
  return true;
});

await attempt('输入解析：完整链接带 ?p=3 / b23.tv 短链 / 垃圾串', () => {
  const u = biliLib.parseBiliInput('https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333&p=3');
  if (u.kind !== 'url' || u.bvid !== 'BV1GJ411x7h7' || u.page !== 3) return 'url: ' + JSON.stringify(u);
  const s = biliLib.parseBiliInput('https://b23.tv/AbCdEf1');
  if (s.kind !== 'short') return 'short: ' + JSON.stringify(s);
  const bad = biliLib.parseBiliInput('随便写的什么');
  if (bad.kind !== 'invalid' || bad.page !== 1) return 'invalid: ' + JSON.stringify(bad);
  return true;
});

const sampleInfo = {
  bvid: 'BV1GJ411x7h7',
  aid: 1,
  title: '【官方 MV】Never Gonna Give You Up - Rick Astley',
  pic: '',
  ownerName: 'UP',
  duration: 213,
  pages: [{ page: 1, cid: 137649199, part: 'P1', duration: 213 }],
};

await attempt('文件名：中文标题 / 非法字符 / ≤120 字节 / 空标题兜底', () => {
  const normal = biliLib.videoFileName({ ...sampleInfo, title: '三体 第一集' }, 1, 64);
  if (normal !== '三体 第一集 [P1] 720P.mp4') return normal;
  const dirty = biliLib.videoFileName({ ...sampleInfo, title: 'a/b:c*d?"e"<f>|g' }, 2, 80);
  if (/[<>:"/\\|?*]/.test(dirty)) return '还有非法字符: ' + dirty;
  if (!/\[P2\] 1080P\.mp4$/.test(dirty)) return dirty;
  const long = biliLib.videoFileName({ ...sampleInfo, title: '长'.repeat(200) }, 1, 112);
  if (new TextEncoder().encode(long).length > 120) return '超长没截断: ' + long.length;
  const empty = biliLib.videoFileName({ ...sampleInfo, title: '' }, 1, 64);
  if (!empty.startsWith('BV1GJ411x7h7')) return '空标题兜底: ' + empty;
  return true;
});

await attempt('playurl 归一化：durl 走单文件（720P 匿名）', () => {
  const r = biliLib.normalizePlayInfo({
    code: 0,
    data: { quality: 64, accept_quality: [64, 16], durl: [{ order: 1, size: 51973319, url: 'https://x/a.mp4' }] },
  });
  if (r.mode !== 'durl' || r.quality !== 64 || r.size !== 51973319) return JSON.stringify(r);
  if (r.accept.join(',') !== '64,16') return 'accept: ' + r.accept.join(',');
  if (r.tracks) return 'durl 不该有 tracks';
  return true;
});

await attempt('playurl 归一化：dash 双轨 + 体积估算 + 优先 avc', () => {
  const r = biliLib.normalizePlayInfo({
    code: 0,
    data: {
      quality: 80,
      accept_quality: [112, 80, 64],
      dash: {
        duration: 213,
        video: [
          { id: 80, bandwidth: 1000, codecs: 'hev1.1.6.L120.90', width: 1920, height: 1080, baseUrl: 'https://x/v1.mp4' },
          { id: 80, bandwidth: 2000, codecs: 'avc1.640028', width: 1920, height: 1080, baseUrl: 'https://x/v2.mp4' },
          { id: 64, bandwidth: 900, codecs: 'avc1.64001F', width: 1280, height: 720, baseUrl: 'https://x/v3.mp4' },
        ],
        audio: [{ id: 30280, bandwidth: 300 }, { id: 30216, bandwidth: 100 }],
      },
    },
  });
  if (r.mode !== 'dash' || r.quality !== 80) return JSON.stringify({ mode: r.mode, quality: r.quality });
  if (!r.tracks || r.tracks.video.length !== 3 || r.tracks.audio.length !== 2) return '轨数量 ' + JSON.stringify(r.tracks);
  // 1080P 有两条：选码率高的 avc；音频选最大
  if (biliLib.pickVideoTrack(r.tracks.video, 80).bandwidth !== 2000) return '没优先 avc';
  if (biliLib.pickAudioTrack(r.tracks.audio).id !== 30280) return '音频选择错';
  if (r.size !== Math.round(((2000 + 300) * 213) / 8)) return 'size=' + r.size;
  return true;
});

await attempt('画质打标与时长格式化', () => {
  if (biliLib.QUALITY_LABEL[64] !== '720P' || biliLib.QUALITY_LABEL[112] !== '1080P+') return '画质表';
  if (biliLib.formatDuration(754) !== '12:34') return biliLib.formatDuration(754);
  if (biliLib.formatDuration(3723) !== '1:02:03') return biliLib.formatDuration(3723);
  return true;
});

await attempt('发现流工具：播放量 / 日期 / 清晰度叫法 / 播放页地址', () => {
  if (biliLib.formatCount(999) !== '999') return 'formatCount 999: ' + biliLib.formatCount(999);
  if (biliLib.formatCount(12345) !== '1.2万') return 'formatCount 1.2万: ' + biliLib.formatCount(12345);
  if (biliLib.formatCount(120000) !== '12万') return 'formatCount 12万: ' + biliLib.formatCount(120000);
  if (biliLib.formatCount(123456789) !== '1.2亿') return 'formatCount 亿: ' + biliLib.formatCount(123456789);
  const ts = Math.floor(new Date(2026, 11, 19, 12, 0, 0).getTime() / 1000);
  if (biliLib.formatDate(ts) !== '2026-12-19') return 'formatDate: ' + biliLib.formatDate(ts);
  if (biliLib.formatDate(0) !== '') return 'formatDate 0 应为空';
  if (biliLib.playQualityLabel(64) !== '高清 720P') return 'playQualityLabel 64: ' + biliLib.playQualityLabel(64);
  if (biliLib.playQualityLabel(80) !== '超清 1080P') return 'playQualityLabel 80';
  if (biliLib.biliVideoUrl('BV1GJ411x7h7') !== 'https://www.bilibili.com/video/BV1GJ411x7h7') return 'videoUrl p1';
  if (biliLib.biliVideoUrl('BV1GJ411x7h7', 3) !== 'https://www.bilibili.com/video/BV1GJ411x7h7?p=3') return 'videoUrl p3';
  if (!biliLib.isBiliPic('https://i0.hdslb.com/bfs/archive/a.jpg')) return 'isBiliPic 应接受 hdslb';
  if (biliLib.isBiliPic('https://evil.example.com/a.jpg')) return 'isBiliPic 应拒绝站外图';
  if (biliLib.isBiliPic('http://i0.hdslb.com/a.jpg')) return 'isBiliPic 只接受 https';
  return true;
});

await attempt('发现流条目转详情：分P 用条目 cid 占位', () => {
  const info = biliLib.feedItemToInfo({
    bvid: 'BV1GJ411x7h7', cid: 137649199, title: '测试', pic: 'https://i0.hdslb.com/a.jpg',
    ownerName: 'UP', duration: 213, play: 1, danmaku: 0, pubdate: 0, reason: '', desc: '',
  });
  return info.bvid === 'BV1GJ411x7h7' && info.pages[0].cid === 137649199 && info.duration === 213 ? true : JSON.stringify(info);
});

await attempt('错误翻译：-404 / -403 / 断网', () => {
  if (biliLib.friendlyBiliError(-404, '啥') !== '视频不存在或已删除') return '404: ' + biliLib.friendlyBiliError(-404, '啥');
  if (!/SESSDATA/.test(biliLib.friendlyBiliError(-403, ''))) return '403: ' + biliLib.friendlyBiliError(-403, '');
  if (!/连不上 B站/.test(biliLib.friendlyBiliError(0, 'getaddrinfo ENOTFOUND api.bilibili.com'))) return '网络';
  // 主进程抛的错会被 Electron 包一层前缀，解包后仍要能翻
  const parsed = biliLib.parseBiliError(
    "Error invoking remote method 'penmods:bili-info': Error: bili:-404:啥",
  );
  return parsed.code === -404 ? true : JSON.stringify(parsed);
});

// ═══════════════ 4. 本地服务 HTTP ═══════════════
section('4. 本地服务');

const distDir = process.env.SMOKE_WEB_ROOT || path.join(appRoot, 'dist');
if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  ok('本地服务：跳过（没有 dist，先跑 npm run build）', true, 'skipped');
} else {
  const { createRequire } = await import('node:module');
  const require = createRequire(path.join(appRoot, 'package.json'));
  const { startServer } = require(path.join(appRoot, 'electron', 'server.cjs'));
  const WebSocket = require('ws');
  const { server } = await startServer({ root: distDir, appVersion: 'smoke' });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const get = async (p, headers) => {
    const r = await realFetch(base + p, { headers });
    return { status: r.status, len: (await r.arrayBuffer()).byteLength };
  };

  await attempt('GET / 返回页面', async () => (await get('/')).status === 200);
  await attempt('SPA fallback', async () => (await get('/plugin-market')).status === 200);
  await attempt('/api/info 返回版本', async () => {
    const r = await realFetch(base + '/api/info');
    const j = await r.json();
    return j.app === 'penmods-installer-desktop' ? true : JSON.stringify(j);
  });
  await attempt('伪造 Host 头 → 403', async () => {
    const http = await import('node:http');
    return await new Promise((resolve) => {
      const rq = http.request({ host: '127.0.0.1', port, path: '/api/info', headers: { Host: 'evil.example.com' } }, (res) => {
        res.resume();
        resolve(res.statusCode === 403 ? true : 'status=' + res.statusCode);
      });
      rq.on('error', (e) => resolve('error: ' + e.message));
      rq.end();
    });
  });
  await attempt('畸形 URL 编码 → 400', async () => (await get('/%E0%A4%A')).status === 400);
  await attempt('路径穿越 → 拒绝', async () => [403, 404].includes((await get('/..%2f..%2fpackage.json')).status));
  await attempt('/api/dl 非白名单 → 403', async () => (await get('/api/dl?url=' + encodeURIComponent('https://evil.example.com/x'))).status === 403);
  await attempt('媒体流：无效 ticket → 404', async () => (await get('/api/bili-stream?k=deadbeef')).status === 404);
  await attempt('媒体流：只接受 GET/HEAD → 405', async () => {
    const http = await import('node:http');
    return await new Promise((resolve) => {
      const rq = http.request({ host: '127.0.0.1', port, path: '/api/bili-stream?k=x', method: 'POST' }, (res) => {
        res.resume();
        resolve(res.statusCode === 405 ? true : 'status=' + res.statusCode);
      });
      rq.on('error', (e) => resolve('error: ' + e.message));
      rq.end();
    });
  });
  await attempt('/api/gh 缺参数 → 400', async () => (await get('/api/gh')).status === 400);
  await attempt('WS 外部 Origin 被拒', async () => {
    return await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/ssh`, { headers: { Origin: 'https://evil.example.com' } });
      const timer = setTimeout(() => { try { ws.terminate(); } catch {} resolve('超时'); }, 4000);
      ws.on('open', () => { clearTimeout(timer); ws.close(); resolve('竟然连上了'); });
      ws.on('error', () => { clearTimeout(timer); resolve(true); });
      ws.on('unexpected-response', (_q, res) => { clearTimeout(timer); resolve(res.statusCode ? true : 'no status'); });
    });
  });
  server.close();
}

// ── 汇总 ──
let pass = 0;
let fail = 0;
console.log('');
for (const r of results) {
  if (r.section) { console.log('\n' + r.section); continue; }
  if (r.pass) pass++;
  else fail++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
}
fs.rmSync(tmpLib, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} 通过${fail ? `，${fail} 失败` : ''}`);
process.exit(fail === 0 ? 0 : 1);
