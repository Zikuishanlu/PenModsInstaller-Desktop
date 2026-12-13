import { useEffect, useState, type ReactNode } from 'react';
import { ghGet, getToken, setToken } from '../../lib/github';
import { BRAND } from '../../lib/branding';
import { checkInstallerUpdate, type UpdateCheck } from '../../lib/updates';
import {
  BILI_LOCAL_KEYS,
  DEFAULT_DEVICE_DIR,
  loadBiliSettings,
  saveBiliSettings,
  subscribeBiliSettings,
} from '../../lib/bili-settings';
import { SESSDATA_KEY, clearSecret, getSecret, setSecret } from '../../lib/secret-store';
import { isBiliAvailable, requireBili } from '../../lib/bili-client';
import {
  IconCheck, IconEye, IconEyeOff, IconRefresh, IconSettings, IconShield, IconTrash, IconVideo,
} from '../../components/icons';

/**
 * 设置页：把原先散落在各页的设置集中到这里
 *   1. GitHub 访问（Token / 限额）
 *   2. 设备连接（默认连接方式、SSH 主机与端口）
 *   3. 本地数据（清除本应用写入的 localStorage）
 *   4. 关于（版本与链接）
 */

/** 本应用写入 localStorage 的全部 key —— 清除缓存按这个白名单来，不碰别人的数据 */
const LOCAL_KEYS = [
  'gh_token',
  'connMode',
  'sshHost',
  'sshPort',
  'pluginsHubTab',
  // 视频模块（保存目录 / 笔上目录 / 自动推送 / 并发数）
  ...BILI_LOCAL_KEYS,
];

function Card({
  title, desc, icon, children,
}: {
  title: string;
  desc?: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="bg-white border border-[#e2e8f0] rounded-xl p-5 space-y-4">
      <div className="flex items-start gap-2">
        <span className="text-[#2563eb] mt-0.5 flex-shrink-0">{icon}</span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#0f172a]">{title}</h2>
          {desc && <p className="text-[11px] text-[#94a3b8] mt-0.5 leading-relaxed">{desc}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function Hint({ kind, children }: { kind: 'ok' | 'error' | 'info'; children: ReactNode }) {
  const style =
    kind === 'ok'
      ? 'text-[#15803d] bg-[#f0fdf4] border-[#bbf7d0]'
      : kind === 'error'
        ? 'text-[#dc2626] bg-[#fef2f2] border-[#fecaca]'
        : 'text-[#64748b] bg-[#f8fafc] border-[#e2e8f0]';
  return (
    <p className={`text-[11px] border rounded-lg px-2.5 py-1.5 ${style}`}>{children}</p>
  );
}

export interface SettingsProps {
  connMode: 'usb' | 'ssh';
  onConnModeChange: (mode: 'usb' | 'ssh') => void;
  sshHost: string;
  onSshHostChange: (host: string) => void;
  sshPort: string;
  onSshPortChange: (port: string) => void;
}

export function Settings(props: SettingsProps) {
  // GitHub
  const [token, setTokenState] = useState(getToken);
  const [showToken, setShowToken] = useState(false);
  const [tokenMsg, setTokenMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [rate, setRate] = useState<{ remaining: number; limit: number } | null>(null);
  const [checking, setChecking] = useState(false);
  // 关于
  const [version, setVersion] = useState('');
  // 检查更新
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [updateState, setUpdateState] = useState<'idle' | 'checking' | 'done' | 'error'>('idle');
  const [updateErr, setUpdateErr] = useState('');
  const [checkedAt, setCheckedAt] = useState('');
  // 本地数据
  const [cleared, setCleared] = useState(false);
  // 视频
  const [bili, setBili] = useState(loadBiliSettings);
  const [sessdata, setSessdata] = useState('');
  const [showSessdata, setShowSessdata] = useState(false);
  const [sessdataSet, setSessdataSet] = useState(false);
  const [sessMsg, setSessMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [ffmpeg, setFfmpeg] = useState<{ found: boolean; version?: string } | null>(null);
  const [ffmpegBusy, setFfmpegBusy] = useState(false);

  // 视频页改了设置（例如在那边换了目录）也要同步过来
  useEffect(() => subscribeBiliSettings(setBili), []);

  useEffect(() => {
    void getSecret(SESSDATA_KEY).then((v) => setSessdataSet(!!v));
  }, []);

  useEffect(() => {
    if (!isBiliAvailable()) return;
    void requireBili().ffmpeg().then(setFfmpeg).catch(() => setFfmpeg({ found: false }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const resp = await fetch('/api/info');
        const info = (await resp.json()) as { version?: string };
        if (!cancelled) setVersion(info.version || '');
      } catch {
        /* 拿不到版本号不影响使用 */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 版本号到手后自动查一次，省得用户还得自己点
  useEffect(() => {
    if (version && updateState === 'idle') void runUpdateCheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, updateState]);

  const saveToken = () => {
    setToken(token);
    setRate(null);
    setTokenMsg({
      kind: 'ok',
      text: token.trim() ? '已保存到本机（重启后仍然有效）' : '已清除保存的 Token',
    });
  };

  /** 把底层的 TLS / DNS 错误翻成人话，否则界面上只有一串英文 */
  const friendlyGhError = (text: string): string => {
    if (/UNABLE_TO_VERIFY_LEAF_SIGNATURE|self.signed|CERT_/i.test(text)) {
      return '证书校验失败：本机可能有代理/加速器在做 TLS 中间人解密，请先关掉它或换一个网络再试';
    }
    if (/ENOTFOUND|EAI_AGAIN/i.test(text)) return '域名解析失败，检查网络或 hosts 文件';
    if (/ECONNREFUSED|ETIMEDOUT|fetch failed/i.test(text)) return '连不上 GitHub，检查网络（代理/加速器）';
    return text;
  };

  /** 检查桌面端本体有没有新版本（只看 GitHub Release 的 tag） */
  const runUpdateCheck = async () => {
    if (!version) return;
    setUpdateState('checking');
    setUpdateErr('');
    try {
      const result = await checkInstallerUpdate(version);
      setUpdate(result);
      setUpdateState('done');
      setCheckedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }));
    } catch (e) {
      setUpdateErr(friendlyGhError(e instanceof Error ? e.message : String(e)));
      setUpdateState('error');
    }
  };

  const checkRate = async () => {
    setChecking(true);
    setTokenMsg(null);
    try {
      // 先把输入框里的值落盘，测的就是当前配置
      setToken(token);
      const data = await ghGet<{ rate?: { remaining: number; limit: number } }>('/rate_limit');
      if (data.rate) {
        setRate(data.rate);
        setTokenMsg({ kind: 'ok', text: `连通正常：剩余 ${data.rate.remaining} / ${data.rate.limit} 次` });
      } else {
        setTokenMsg({ kind: 'error', text: '连通但返回格式异常' });
      }
    } catch (e) {
      setRate(null);
      setTokenMsg({ kind: 'error', text: friendlyGhError(e instanceof Error ? e.message : String(e)) });
    } finally {
      setChecking(false);
    }
  };

  /** SESSDATA 只进 IndexedDB，不进 localStorage */
  const saveSessdata = async () => {
    const value = sessdata.trim();
    try {
      await setSecret(SESSDATA_KEY, value);
      setSessdataSet(!!value);
      setSessdata('');
      setSessMsg({ kind: 'ok', text: value ? '已保存，1080P 现在可以下载了' : '已清除 SESSDATA' });
      // 触发一次设置变更通知，视频页据此刷新「能不能下 1080P」
      saveBiliSettings({});
    } catch (e) {
      setSessMsg({ kind: 'error', text: '保存失败：' + (e instanceof Error ? e.message : String(e)) });
    }
  };

  const clearSessdata = async () => {
    try {
      await setSecret(SESSDATA_KEY, '');
      setSessdata('');
      setSessdataSet(false);
      setSessMsg({ kind: 'ok', text: '已清除 SESSDATA，之后只能下 720P' });
      saveBiliSettings({});
    } catch (e) {
      setSessMsg({ kind: 'error', text: '清除失败：' + (e instanceof Error ? e.message : String(e)) });
    }
  };

  const pickBiliDir = async () => {
    try {
      const dir = await requireBili().pickDir();
      if (dir) setBili(saveBiliSettings({ dir }));
    } catch (e) {
      setSessMsg({ kind: 'error', text: '选目录失败：' + (e instanceof Error ? e.message : String(e)) });
    }
  };

  const detectFfmpeg = async () => {
    if (!isBiliAvailable()) return;
    setFfmpegBusy(true);
    try {
      setFfmpeg(await requireBili().ffmpeg());
    } catch {
      setFfmpeg({ found: false });
    } finally {
      setFfmpegBusy(false);
    }
  };

  const clearLocal = () => {
    const ok = window.confirm(
      '清除本应用保存在本机的设置？\n\n会清掉：GitHub Token、默认连接方式、SSH 主机与端口、页签记忆、\n视频保存目录与 B站 SESSDATA。\n（不会动设备上的文件，也不会删已下载的视频）',
    );
    if (!ok) return;
    for (const key of LOCAL_KEYS) {
      try { localStorage.removeItem(key); } catch { /* 隐私模式 */ }
    }
    // SESSDATA 在 IndexedDB 里，同样要清 —— 它是登录态，不能留在机器上
    void clearSecret(SESSDATA_KEY);
    setSessdataSet(false);
    setSessdata('');
    setBili(loadBiliSettings());
    setTokenState('');
    setRate(null);
    setCleared(true);
  };

  const tokenHint = token.trim()
    ? '已配置 Token（限额 5000 次/小时）'
    : '未配置（匿名限额 60 次/小时，市场扫描多时会触发限流）';

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-[#0f172a] flex items-center gap-1.5">
          <IconSettings className="w-4 h-4" /> 设置
        </h2>
        <p className="text-[11px] text-[#94a3b8] mt-0.5">
          这里的配置都只保存在本机（浏览器 localStorage），不会上传到任何地方
        </p>
      </div>

      {/* ── GitHub 访问 ── */}
      <Card
        title="GitHub 访问"
        desc="插件市场要读 GitHub API。未配置 Token 时匿名限额 60 次/小时，刷新频繁时容易触发限流。"
        icon={<IconShield className="w-4 h-4" />}
      >
        <div className="space-y-2">
          <label className="text-[10px] text-[#94a3b8] block">GitHub Token（可选）</label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                value={token}
                onChange={(e) => setTokenState(e.target.value)}
                type={showToken ? 'text' : 'password'}
                placeholder="ghp_… / github_pat_…"
                spellCheck={false}
                className="w-full px-3 py-2 pr-9 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                title={showToken ? '隐藏' : '显示'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#94a3b8] hover:text-[#0f172a] p-0.5"
              >
                {showToken ? <IconEyeOff className="w-4 h-4" /> : <IconEye className="w-4 h-4" />}
              </button>
            </div>
            <button
              onClick={saveToken}
              className="text-[11px] px-3 py-2 bg-[#0f172a] text-white rounded-lg hover:bg-[#1e293b] flex-shrink-0"
            >
              保存
            </button>
            <button
              onClick={() => void checkRate()}
              disabled={checking}
              className="text-[11px] px-3 py-2 border border-[#e2e8f0] rounded-lg text-[#64748b] hover:bg-[#f8fafc] flex items-center gap-1 flex-shrink-0 disabled:opacity-50"
            >
              {checking ? <IconRefresh className="w-3.5 h-3.5 animate-spin" /> : <IconRefresh className="w-3.5 h-3.5" />}
              测试连接
            </button>
          </div>
          <p className="text-[10px] text-[#94a3b8]">{tokenHint}</p>
          {tokenMsg && <Hint kind={tokenMsg.kind}>{tokenMsg.text}</Hint>}
          {rate && (
            <p className="text-[10px] text-[#94a3b8]">
              Core 限额 {rate.remaining} / {rate.limit}（GitHub 每小时重置一次）
            </p>
          )}
          <p className="text-[10px] text-[#94a3b8]">
            在 GitHub <em>Settings → Developer settings → Personal access tokens</em> 生成，只需
            <code className="bg-[#f1f5f9] px-1 rounded mx-0.5">public_repo</code>（或只读 <code className="bg-[#f1f5f9] px-1 rounded">read:user</code>）即可。
          </p>
        </div>

      </Card>

      {/* ── 设备连接 ── */}
      <Card
        title="设备连接"
        desc="选择连接方式，并填好 SSH 的默认地址。切换后立即生效。"
        icon={<IconShield className="w-4 h-4" />}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg bg-[#f1f5f9] p-0.5">
            {([['usb', 'USB 数据线'], ['ssh', 'SSH 无线']] as const).map(([id, label]) => (
              <button
                key={id}
                onClick={() => props.onConnModeChange(id)}
                className={`px-3 py-1.5 text-xs rounded-md transition-colors ${
                  props.connMode === id
                    ? 'bg-white text-[#0f172a] shadow-sm font-medium'
                    : 'text-[#64748b] hover:text-[#0f172a]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-[#94a3b8] flex-1 min-w-[12rem]">
            USB 需要打开设备的 ADB 调试；SSH 需要设备已开启 SSH 服务（可在「开启 SSH」页打开）。
          </p>
        </div>

        {props.connMode === 'ssh' && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] text-[#94a3b8] block mb-1">默认主机（IP）</label>
                <input
                  value={props.sshHost}
                  onChange={(e) => props.onSshHostChange(e.target.value)}
                  placeholder="192.168.1.100"
                  spellCheck={false}
                  className="w-full px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-[#94a3b8] block mb-1">默认端口</label>
                <input
                  value={props.sshPort}
                  onChange={(e) => props.onSshPortChange(e.target.value)}
                  placeholder="22"
                  spellCheck={false}
                  className="w-full px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
                />
              </div>
            </div>
            <p className="text-[10px] text-[#94a3b8]">
              密码不保存在本机 —— 每次连接时在顶部状态栏输入，默认用户名 <code className="bg-[#f1f5f9] px-1 rounded">root</code>。
            </p>
          </div>
        )}
      </Card>

      {/* ── 视频 ── */}
      <Card
        title="视频"
        desc="B站 视频下载到哪个目录、推到笔上哪个目录，以及 1080P 需要的登录态。"
        icon={<IconVideo className="w-4 h-4" />}
      >
        <div className="space-y-3">
          <div>
            <label className="text-[10px] text-[#94a3b8] block mb-1">保存目录（本机）</label>
            <div className="flex gap-2">
              <input
                value={bili.dir}
                readOnly
                placeholder={isBiliAvailable() ? '默认：下载目录\PenMods视频' : '仅桌面端可用'}
                className="flex-1 px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none bg-[#f8fafc] text-[#334155] font-mono truncate"
              />
              <button
                onClick={() => void pickBiliDir()}
                disabled={!isBiliAvailable()}
                className="text-[11px] px-3 py-2 border border-[#e2e8f0] rounded-lg text-[#64748b] hover:bg-[#f8fafc] flex-shrink-0 disabled:opacity-40"
              >
                更改
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[10px] text-[#94a3b8] block mb-1">笔上目录（推送目标）</label>
              <input
                value={bili.deviceDir}
                onChange={(e) => setBili(saveBiliSettings({ deviceDir: e.target.value }))}
                placeholder={DEFAULT_DEVICE_DIR}
                spellCheck={false}
                className="w-full px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
              />
            </div>
            <div>
              <label className="text-[10px] text-[#94a3b8] block mb-1">同时下载数</label>
              <select
                value={bili.parallel}
                onChange={(e) => setBili(saveBiliSettings({ parallel: Number(e.target.value) }))}
                className="w-full px-3 py-2 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] bg-white"
              >
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>{n} 个</option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={bili.autoPush}
              onChange={() => setBili(saveBiliSettings({ autoPush: !bili.autoPush }))}
              className="accent-[#2563eb]"
            />
            <span className="text-[11px] text-[#0f172a]">下载完成后自动推送到笔</span>
            <span className="text-[10px] text-[#94a3b8]">默认关闭；没合并的双轨文件不会自动推</span>
          </label>

          <div className="border-t border-[#e2e8f0] pt-3 space-y-2">
            <label className="text-[10px] text-[#94a3b8] block">SESSDATA（1080P 需要）</label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  value={sessdata}
                  onChange={(e) => setSessdata(e.target.value)}
                  type={showSessdata ? 'text' : 'password'}
                  placeholder={sessdataSet ? '已保存（重新输入可覆盖）' : '粘贴 SESSDATA'}
                  spellCheck={false}
                  className="w-full px-3 py-2 pr-9 text-xs border border-[#e2e8f0] rounded-lg outline-none focus:border-[#2563eb] font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowSessdata((v) => !v)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#94a3b8] hover:text-[#0f172a] p-0.5"
                  title={showSessdata ? '隐藏' : '显示'}
                >
                  {showSessdata ? <IconEyeOff className="w-4 h-4" /> : <IconEye className="w-4 h-4" />}
                </button>
              </div>
              <button
                onClick={() => void saveSessdata()}
                className="text-[11px] px-3 py-2 bg-[#0f172a] text-white rounded-lg hover:bg-[#1e293b] flex-shrink-0"
              >
                保存
              </button>
              {sessdataSet && (
                <button
                  onClick={() => void clearSessdata()}
                  className="text-[11px] px-3 py-2 border border-[#fecaca] text-[#dc2626] rounded-lg hover:bg-[#fef2f2] flex-shrink-0"
                >
                  清除
                </button>
              )}
            </div>
            <p className="text-[10px] text-[#94a3b8]">
              最省事的办法：打开「视频 → 浏览」，在里面正常登录 B站，登录态会自动带过来，这里就能看到「已保存」。
              也可以手动填：浏览器登录 B站 → F12 → Application → Cookies → 复制 <code className="bg-[#f1f5f9] px-1 rounded">SESSDATA</code>。
              只用于拉 1080P，存在本机 IndexedDB 里，不写 localStorage、不上传。
            </p>
            {sessMsg && <Hint kind={sessMsg.kind}>{sessMsg.text}</Hint>}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-[10px] text-[#94a3b8]">ffmpeg</span>
            {ffmpeg?.found ? (
              <span className="text-[#15803d]">已找到{ffmpeg.version ? ` · ${ffmpeg.version.replace(/^ffmpeg version /, '')}` : ''}</span>
            ) : (
              <span className="text-[#b45309]">未找到（1080P 只能下载不合并）</span>
            )}
            <button
              onClick={() => void detectFfmpeg()}
              disabled={ffmpegBusy || !isBiliAvailable()}
              className="ml-auto text-[10px] px-2.5 py-1 border border-[#e2e8f0] rounded-lg text-[#64748b] hover:bg-[#f8fafc] flex items-center gap-1 disabled:opacity-50"
            >
              <IconRefresh className={`w-3 h-3 ${ffmpegBusy ? 'animate-spin' : ''}`} /> 重新检测
            </button>
          </div>
        </div>
      </Card>

      {/* ── 本地数据 ── */}
      <Card
        title="本地数据"
        desc="清除本应用写在本机的设置。设备上的文件、安装日志都不受影响。"
        icon={<IconTrash className="w-4 h-4" />}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={clearLocal}
            className="text-[11px] px-3 py-1.5 border border-[#fecaca] text-[#dc2626] rounded-lg hover:bg-[#fef2f2] flex items-center gap-1"
          >
            <IconTrash className="w-3.5 h-3.5" /> 清除本地设置
          </button>
          <span className="text-[10px] text-[#94a3b8]">
            GitHub Token / 连接方式 / SSH 地址 / 页签记忆 / 视频设置 / SESSDATA
          </span>
        </div>
        {cleared && (
          <Hint kind="ok">
            已清除。刷新页面后会回到默认状态
            <button onClick={() => location.reload()} className="ml-2 underline hover:text-[#15803d]">立即刷新</button>
          </Hint>
        )}
      </Card>

      {/* ── 关于 ── */}
      <Card
        title="关于"
        desc={`${BRAND.appName}${version ? ' · v' + version : ''}`}
        icon={<IconCheck className="w-4 h-4" />}
      >
        {/* 检查更新：桌面端本体，跟设备侧 OTA 无关 */}
        <div className="border border-[#e2e8f0] rounded-lg px-3 py-2 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[#0f172a] font-medium">
              桌面端本体 {version ? 'v' + version : '—'}
            </span>
            <button
              onClick={() => void runUpdateCheck()}
              disabled={updateState === 'checking' || !version}
              className="text-[11px] px-2.5 py-1 border border-[#e2e8f0] rounded-lg text-[#334155] hover:bg-[#f8fafc] disabled:opacity-50 flex items-center gap-1"
            >
              <IconRefresh className={`w-3.5 h-3.5 ${updateState === 'checking' ? 'animate-spin' : ''}`} />
              {updateState === 'checking' ? '检查中…' : '检查更新'}
            </button>
            {updateState === 'done' && update && !update.hasUpdate && (
              <span className="text-[11px] text-[#15803d]">已是最新版本</span>
            )}
            {updateState === 'done' && update && update.hasUpdate && (
              <span className="text-[11px] text-[#b45309] font-medium">有新版本 v{update.latest}</span>
            )}
            {checkedAt && <span className="text-[10px] text-[#94a3b8]">{checkedAt} 检查</span>}
          </div>
          {updateState === 'error' && (
            <p className="text-[11px] text-[#dc2626]">{updateErr || '检查失败'}</p>
          )}
          {updateState === 'done' && update && update.hasUpdate && (
            <>
              <p className="text-[11px] text-[#64748b]">
                当前 v{update.current} → 最新 v{update.latest}
                {update.publishedAt && ` · ${update.publishedAt.slice(0, 10)} 发布`}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={update.url}
                  target="_blank"
                  rel="noopener"
                  className="text-[11px] px-2.5 py-1 bg-[#2563eb] text-white rounded-lg hover:bg-[#1d4ed8]"
                >
                  去下载新版本
                </a>
                <span className="text-[10px] text-[#94a3b8]">不会自动更新，下载后关掉本程序再安装</span>
              </div>
              {update.notes && (
                <pre className="text-[10px] text-[#64748b] bg-[#f8fafc] border border-[#e2e8f0] rounded-lg p-2 max-h-32 overflow-auto whitespace-pre-wrap break-words">
                  {update.notes}
                </pre>
              )}
            </>
          )}
        </div>

        <div className="text-[11px] text-[#64748b] space-y-1.5">
          <p>
            本项目基于 <a href={BRAND.upstream} target="_blank" rel="noopener" className="text-[#2563eb] hover:underline">PenUniverse/PenMods</a>
            {' '}修改，遵循 {BRAND.license} 协议，仅供学习研究使用。
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <a href={BRAND.repo} target="_blank" rel="noopener" className="text-[#2563eb] hover:underline">项目仓库</a>
            <a href={BRAND.webRepo} target="_blank" rel="noopener" className="text-[#2563eb] hover:underline">网页版源码</a>
            <a href={BRAND.site} target="_blank" rel="noopener" className="text-[#2563eb] hover:underline">在线版</a>
            <a href={BRAND.licenseUrl} target="_blank" rel="noopener" className="text-[#2563eb] hover:underline">{BRAND.license} 许可证</a>
          </div>
          <p className="text-[10px] text-[#94a3b8]">©{BRAND.year} {BRAND.author}</p>
        </div>
      </Card>
    </div>
  );
}

export default Settings;
