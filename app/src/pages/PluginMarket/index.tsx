import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DeviceConnection } from '../../lib/device';
import {
  discoverPlugins, type MarketPlugin,
} from '../../lib/market';
import { downloadBytes, getToken, setToken, listInstalledPluginDirs } from '../../lib/github';
import { installPluginBytes, type InstallStage } from '../../lib/market-install';
import { IconRefresh, IconPackage, IconCheck } from '../../components/icons';

export interface PluginMarketProps {
  conn: DeviceConnection | null;
  connected: boolean;
  onLog: (msg: string) => void;
}

function Spinner({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="10" opacity="0.3" />
      <path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round" />
    </svg>
  );
}

function fmtDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function PluginMarket({ conn, connected, onLog }: PluginMarketProps) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<MarketPlugin[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<string[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [stage, setStage] = useState<InstallStage | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [token, setTokenState] = useState(getToken);
  const [manualUrl, setManualUrl] = useState('');

  const refreshInstalled = useCallback(async () => {
    if (!connected || !conn) { setInstalled([]); return; }
    try {
      setInstalled(await listInstalledPluginDirs(conn));
    } catch (e) {
      // 读不出来 ≠ 没装。给用户一个明确错误，别静默展示空列表。
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [connected, conn]);

  const load = useCallback(async (force: boolean) => {
    setLoading(true); setError(null);
    try {
      const list = await discoverPlugins(force, msg => onLog(msg));
      setItems(list);
      onLog(`插件市场：共发现 ${list.length} 个插件`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [onLog]);

  useEffect(() => { void load(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void refreshInstalled(); }, [refreshInstalled]);

  const doInstall = async (p: MarketPlugin) => {
    if (!conn || !connected) { setError('请先连接设备（USB 或 SSH）'); return; }
    setBusyKey(p.key); setStage({ phase: '下载插件…' }); setError(null);
    onLog(`开始安装插件：${p.name} (${p.key})`);
    try {
      const bytes = await downloadBytes(p.zipUrl, (prog) => {
        setStage({ phase: '下载插件…', received: prog.received, total: prog.total });
      });
      await installPluginBytes(conn, bytes, onLog, setStage, p.metaDir);
      await refreshInstalled();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg); onLog(`✗ 安装失败：${msg}`);
    } finally {
      setBusyKey(null); setStage(null);
    }
  };

  const installFromUrl = async () => {
    const url = manualUrl.trim();
    if (!url) return;
    if (!conn || !connected) { setError('请先连接设备'); return; }
    setBusyKey('__url__'); setStage({ phase: '下载…' }); setError(null);
    try {
      const bytes = await downloadBytes(url, (prog) => {
        setStage({ phase: '下载…', received: prog.received, total: prog.total });
      });
      await installPluginBytes(conn, bytes, onLog, setStage);
      await refreshInstalled();
      setManualUrl('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey(null); setStage(null);
    }
  };

  const filtered = useMemo(() => {
    if (!items) return null;
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(p =>
      [p.name, p.repo, p.description, p.author].join(' ').toLowerCase().includes(q));
  }, [items, query]);

  return (
    <section className="space-y-4">
      {/* 工具栏 */}
      <div className="card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#38414f] flex items-center gap-1.5">
              <IconPackage className="w-4 h-4" /> 插件市场
            </h2>
            <p className="text-[11px] text-[#8a92a0] mt-0.5">
              内置清单里的插件仓库各读一份 <code className="bg-[#f0f8fc] px-1 rounded">metadata.json</code>，直接装到设备的 PenMods 插件目录
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button onClick={() => setShowSettings(s => !s)}
              className="btn btn-ghost btn-xs">
              设置
            </button>
            <button onClick={() => void load(true)} disabled={loading}
              className="btn btn-ghost btn-xs flex items-center gap-1 disabled:opacity-50">
              {loading ? <Spinner /> : <IconRefresh className="w-3.5 h-3.5" />} 刷新
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input value={query} onChange={e => setQuery(e.target.value)}
            placeholder="搜索插件名称 / 描述…"
            className="flex-1 px-3 py-2 text-xs border border-[#e8ebf1] rounded-xl outline-none focus:border-[#00a1d6]" />
        </div>

        {showSettings && (
          <div className="border border-[#e8ebf1] rounded-xl p-3 space-y-2 bg-[#f6f7fb]">
            <label className="text-[10px] text-[#8a92a0] block">GitHub Token（可选，仅用于提高 API 限额；本地保存）</label>
            <div className="flex gap-2">
              <input value={token} onChange={e => setTokenState(e.target.value)} type="password"
                placeholder="ghp_… / github_pat_…"
                className="flex-1 px-3 py-1.5 text-xs border border-[#e8ebf1] rounded-xl outline-none focus:border-[#00a1d6] font-mono bg-white" />
              <button onClick={() => { setToken(token); onLog(token ? '已保存 GitHub Token' : '已清除 GitHub Token'); }}
                className="btn btn-primary btn-xs">保存</button>
            </div>
            <p className="text-[10px] text-[#8a92a0]">
              没有 Token 时 GitHub 匿名限额为 60 次/小时，扫描仓库较多时可能触发限流。
            </p>
            <label className="text-[10px] text-[#8a92a0] block pt-1">从 ZIP 地址安装（任意 GitHub / 直链插件包）</label>
            <div className="flex gap-2">
              <input value={manualUrl} onChange={e => setManualUrl(e.target.value)} placeholder="https://…/plugin.zip"
                className="flex-1 px-3 py-1.5 text-xs border border-[#e8ebf1] rounded-xl outline-none focus:border-[#00a1d6] bg-white" />
              <button onClick={() => void installFromUrl()} disabled={!connected || !manualUrl || busyKey === '__url__'}
                className="btn btn-ghost btn-xs">安装</button>
            </div>
          </div>
        )}

        {!connected && (
          <p className="text-[11px] text-[#d98a1f] bg-[#fff5e2] border border-[#f6e0b8] rounded-xl px-3 py-1.5">
            未连接设备：可以浏览市场，连上设备后才能安装。
          </p>
        )}
        {error && (
          <div className="flex items-start gap-2 text-[11px] text-[#e05a5a] bg-[#fdeeee] border border-[#f6d5d5] rounded-xl px-3 py-2">
            <span className="flex-1 break-all">{error}</span>
            <button onClick={() => setError(null)} className="text-[#8a92a0]">✕</button>
          </div>
        )}
      </div>

      {/* 列表 */}
      {loading && !items && (
        <div className="card p-8 text-center text-xs text-[#8a92a0] flex items-center justify-center gap-2">
          <Spinner /> 正在读取内置插件清单…
        </div>
      )}

      {filtered && filtered.length === 0 && !loading && (
        <div className="card p-6 space-y-3">
          <p className="text-sm font-medium text-[#38414f]">内置清单里暂时没有可用的插件</p>
          <p className="text-[11px] text-[#5e6570] leading-relaxed">
            插件市场通过仓库里的 <code className="bg-[#f0f8fc] px-1 rounded">metadata.json</code> 识别插件。
            把你的插件推送到 GitHub，并在仓库根目录（或 plugin/、src/ 子目录）放一个 metadata.json 即可：
          </p>
          <pre className="overflow-x-auto rounded-xl bg-gradient-to-br from-[#232b37] to-[#1c232e] p-3 text-[10px] leading-relaxed text-[#d9f1fa] shadow-inner">{`{
  "id": "com.example.myplugin",
  "name": "我的插件",
  "version": "1.0.0",
  "author": "你的名字",
  "description": "插件说明",
  "icon": "file://userdisk/PenMods/plugins/myplugin/icon.png",
  "main_qml": "main.qml"
}`}</pre>
          <p className="text-[11px] text-[#8a92a0]">
            想加插件就把它加到 <code className="bg-[#f0f8fc] px-1 rounded">app/src/lib/market.ts</code> 的
            <code className="bg-[#f0f8fc] px-1 rounded">FEATURED_PLUGINS</code>（插件不在仓库根目录时用 <code className="bg-[#f0f8fc] px-1 rounded">owner/repo#目录</code> 指定）；
            也可以点「设置」用 ZIP 直链安装。
          </p>
        </div>
      )}

      {filtered && filtered.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filtered.map(p => {
            const isInstalled = installed.includes(p.installName);
            const busy = busyKey === p.key;
            return (
              <div key={p.key} className="card p-3 flex flex-col gap-2">
                <div className="flex gap-2.5 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#00a1d6] to-[#2bb8e2] flex items-center justify-center flex-shrink-0 overflow-hidden">
                    {p.iconUrl ? (
                      <img src={p.iconUrl} alt="" className="w-full h-full object-cover"
                        onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }} />
                    ) : (
                      <span className="text-white text-sm font-semibold">{p.name.slice(0, 1)}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-medium text-[#38414f] truncate">{p.name}</span>
                      {p.version && <span className="text-[10px] text-[#00a1d6] bg-[#e8f6fb] px-1 rounded flex-shrink-0">v{p.version}</span>}
                      {isInstalled && (
                        <span className="text-[10px] text-[#14a173] bg-[#ebfbf4] px-1 rounded flex items-center gap-0.5 flex-shrink-0">
                          <IconCheck className="w-2.5 h-2.5" />已装
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-[#8a92a0] truncate">
                      {p.owner}/{p.repo} · ★{p.stars} · {fmtDate(p.updatedAt)}
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-[#5e6570] leading-snug line-clamp-2 min-h-[2.2em]">{p.description || '（无描述）'}</p>
                <div className="flex items-center gap-2 mt-auto">
                  <button onClick={() => void window.penmodsDesktop?.openExternal(`https://github.com/${p.key}`)}
                    className="text-[10px] text-[#8a92a0] hover:text-[#00a1d6]">查看仓库</button>
                  <button onClick={() => void doInstall(p)} disabled={!connected || busy}
                    className="btn btn-primary btn-xs ml-auto">
                    {busy ? <><Spinner className="w-3 h-3" />安装中</> : isInstalled ? '重新安装' : '安装'}
                  </button>
                </div>
                {busy && stage && (
                  <div className="space-y-1">
                    <div className="progress-track h-1"><div className="progress-bar" style={{ width: pct(stage) }} /></div>
                    <div className="text-[10px] text-[#8a92a0]">{stageText(stage)}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function pct(s: InstallStage): string {
  if (s.total && s.received != null) return Math.min(100, Math.round((s.received / s.total) * 100)) + '%';
  return '100%';
}

function stageText(s: InstallStage): string {
  if (s.total && s.received != null) {
    const mb = (n: number) => (n / 1048576).toFixed(1) + 'MB';
    return `${s.phase} ${mb(s.received)} / ${mb(s.total)}`;
  }
  return s.phase;
}
