import { Component, useState, useCallback, useRef, useEffect, useMemo, type ComponentType, type ReactNode } from 'react';
import { AdbManager, type AdbProgressEvent, type DeviceStatus as DeviceStatusType } from './lib/adb';
import { Installer } from './lib/installer';
import { createSSHConnection } from './lib/device';
import type { DeviceConnection } from './lib/device';
import { FileManager } from './pages/FileManager';
import { Shell } from './pages/Shell';
import { EnableSSH } from './pages/EnableSSH';
import { PluginsHub } from './pages/hubs';
import { OtaPage } from './pages/OtaPage';
import { Settings } from './pages/Settings';
import { VideoDownload } from './pages/VideoDownload';
import { connectSSHProxy, disconnectSSH, setOnDisconnect } from './lib/ssh';
import { getInstallFiles, getInstallFilesFromZip, type InstallFile } from './lib/files';
import {
  analyzeManualFile,
  downloadAsset,
  extractCoreLibs,
  fetchCatalog,
  fetchLatestRelease,
  COMPONENT_INFO,
  formatSize,
  friendlyFetchError,
  hasUpdater,
  sha256Hex,
  type ComponentOption,
  type ManualBundle,
  type PenmodsRelease,
} from './lib/penmods';
import type { ComponentPayload, InstallState } from './lib/installer';
import { IconPackage, IconUsb, IconZap, IconCheck,
  IconRefresh, IconUpload, IconTerminal, IconX, IconFolder, IconShield,
  IconSettings, IconVideo, type IconProps
} from './components/icons';
import { DisclaimerModal } from './components/DisclaimerModal';
import { BRAND } from './lib/branding';

/** 错误边界 - 防止文件管理器崩溃导致整个页面白屏 */
class FileManagerErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-white border border-[#e8ebf1] rounded-xl p-8 text-center">
          <svg className="w-12 h-12 text-[#e05a5a] mx-auto mb-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <p className="text-sm font-medium text-[#e05a5a] mb-2">文件管理器加载异常</p>
          <p className="text-xs text-[#5e6570] mb-4">{this.state.error?.message || '未知错误'}</p>
          <button onClick={() => this.setState({ hasError: false, error: null })}
            className="text-xs px-4 py-1.5 bg-[#00a1d6] text-white rounded-xl hover:bg-[#008fc0]">重试</button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** 安装步骤 */
type Step = 'idle' | 'installing' | 'done' | 'error';

/** 工具标签 */
type ToolTab = 'penmods' | 'video' | 'files' | 'plugins' | 'ssh' | 'enable-ssh' | 'ota' | 'settings';

interface NavTab {
  id: ToolTab;
  label: string;
  icon: ComponentType<IconProps>;
}

/** 页签面板：首次进入才挂载，之后只切显隐 —— 切页不会打断正在跑的任务（下载 / 推送 / 安装 / 终端会话） */
function KeptTab({ tab, active, mounted, children }: {
  tab: ToolTab;
  active: boolean;
  mounted: Set<ToolTab>;
  children: ReactNode;
}) {
  useEffect(() => {
    // 重新显示时通知一次，终端之类靠 window resize 重新适配尺寸
    if (active) window.dispatchEvent(new Event('resize'));
  }, [active]);
  if (!mounted.has(tab)) return null;
  return (
    <div className={active ? 'space-y-6' : 'hidden'} data-tab-panel={tab}>
      {children}
    </div>
  );
}

/** 侧边栏 · 常用功能 */
const TABS_MAIN: NavTab[] = [
  { id: 'penmods', label: 'PenMods 安装', icon: IconZap },
  { id: 'video', label: '视频', icon: IconVideo },
  { id: 'plugins', label: '插件安装', icon: IconPackage },
  { id: 'ssh', label: '终端', icon: IconTerminal },
  { id: 'files', label: '文件管理', icon: IconFolder },
];

/** 侧边栏 · 工具 */
const TABS_TOOLS: NavTab[] = [
  { id: 'enable-ssh', label: '开启 SSH', icon: IconShield },
  { id: 'ota', label: 'OTA 更新', icon: IconRefresh },
  { id: 'settings', label: '设置', icon: IconSettings },
];

const TAB_DESC: Record<ToolTab, string> = {
  penmods: '在线组件 · 手动安装包 · 一键推送到词典笔',
  video: '发现、播放 B 站视频，下载后直接推送到词典笔',
  plugins: '安装本地插件，或从插件市场一键获取',
  ssh: 'ADB / SSH 终端',
  files: '浏览、上传与下载词典笔文件',
  'enable-ssh': '通过 USB 引导开启设备 SSH 服务',
  ota: '拉取并安装 PenMods 运行时更新',
  settings: 'GitHub 访问、设备连接、视频与本地数据',
};

const ALL_TABS: NavTab[] = [...TABS_MAIN, ...TABS_TOOLS];

function manualKindText(bundle: ManualBundle): string {
  switch (bundle.kind) {
    case 'update':
      return '官方完整包（会先安装更新启动器）';
    case 'component':
      return `组件包 · ${COMPONENT_INFO[bundle.componentId || '']?.name || bundle.componentId || '未知组件'} · ${bundle.entries.length} 个文件`;
    case 'legacy':
      return `老式安装包 · ${bundle.entries.length} 个文件（推库 + patch.sh）`;
    case 'so':
      return '单个动态库，直接推送';
    default:
      return '未识别的文件';
  }
}

function App() {
  const [activeTab, setActiveTab] = useState<ToolTab>('penmods');
  // 打开过的页签：切走只是隐藏，组件不卸载，正在跑的任务不会断
  const [mountedTabs, setMountedTabs] = useState<Set<ToolTab>>(() => new Set<ToolTab>(['penmods']));
  const goTab = useCallback((id: ToolTab) => {
    setMountedTabs(prev => (prev.has(id) ? prev : new Set(prev).add(id)));
    setActiveTab(id);
  }, []);
  // 状态
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatusType>('idle');
  const [deviceInfo, setDeviceInfo] = useState<{ model: string; serial: string } | null>(null);
  const [step, setStep] = useState<Step>('idle');
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const [selectedCert, setSelectedCert] = useState(true);
  const [release, setRelease] = useState<PenmodsRelease | null>(null);
  const [catalog, setCatalog] = useState<ComponentOption[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedComps, setSelectedComps] = useState<Set<string>>(() => new Set(['core']));
  const [manual, setManual] = useState<ManualBundle | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [updateSo, setUpdateSo] = useState<Uint8Array | null>(null);
  const [updateSoName, setUpdateSoName] = useState<string>('');
  const [logCollapsed, setLogCollapsed] = useState(true);

  const adbRef = useRef<AdbManager | null>(null);
  const installerRef = useRef<Installer | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  // 连接模式: USB(ADB) 或 SSH（状态持久化到 localStorage）
  const [connMode, setConnMode] = useState<'usb' | 'ssh'>(() => {
    const saved = localStorage.getItem('connMode');
    return saved === 'ssh' ? 'ssh' : 'usb';
  });
  const [sshHost, setSshHost] = useState(() => localStorage.getItem('sshHost') || '');
  const [sshPort, setSshPort] = useState(() => localStorage.getItem('sshPort') || '22');
  const [sshPassword, setSshPassword] = useState('');
  const [showSshPanel, setShowSshPanel] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showDisclaimer, setShowDisclaimer] = useState(true);
  // 卸载/重置等一次性操作的提示（不进安装日志区，那块只在安装时渲染）
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null);

  // 持久化 SSH 配置
  useEffect(() => { localStorage.setItem('connMode', connMode); }, [connMode]);
  useEffect(() => { localStorage.setItem('sshHost', sshHost); }, [sshHost]);
  useEffect(() => { localStorage.setItem('sshPort', sshPort); }, [sshPort]);
  // 密码是设备的 root 口令，不再落盘（旧版本曾明文存 localStorage）。
  // 顺手清掉历史遗留的那一份。
  useEffect(() => { localStorage.removeItem('sshPassword'); }, []);

  // 自动滚动日志
  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [log]);

  /** 统一的「连接意外丢失」处理（USB 拔线/设备重启、SSH 掉线/代理崩溃都走这里） */
  const handleConnectionLost = useCallback(() => {
    adbRef.current = null;
    setDeviceStatus('idle');
    setDeviceInfo(null);
    setLog(prev =>
      prev[prev.length - 1]?.includes('连接已断开')
        ? prev
        : [...prev, '[warn] 设备连接已断开，请重新连接']
    );
  }, []);

  // SSH 意外掉线 → 刷新状态（主动断开不会触发）
  useEffect(() => {
    setOnDisconnect(handleConnectionLost);
    return () => setOnDisconnect(null);
  }, [handleConnectionLost]);

  // USB 物理拔线兜底（ADB 传输层的 disconnected 在 handleConnect 里另行监听）
  useEffect(() => {
    const handler = () => { if (adbRef.current) handleConnectionLost(); };
    navigator.usb?.addEventListener('disconnect', handler);
    return () => navigator.usb?.removeEventListener('disconnect', handler);
  }, [handleConnectionLost]);

  const onProgress = useCallback((event: AdbProgressEvent) => {
    if (event.type === 'connected') setDeviceStatus('connected');
    else if (event.type === 'error') setError(event.message);
    if (event.type === 'log' || event.type === 'status') {
      setLog(prev => [...prev, `[${event.type}] ${event.message}`]);
    }
  }, []);

  /** 连接设备 */
  const handleConnect = async () => {
    setError(null);
    setLog(prev => [...prev, '[info] 正在连接设备…']);
    setShowSshPanel(false);

    if (!AdbManager.isSupported) {
      const s = AdbManager.supportStatus;
      setError('浏览器不支持 WebUSB: ' + (s.reason || ''));
      setLog(prev => [...prev, '[error] 浏览器不支持 WebUSB']);
      return;
    }

    const adb = new AdbManager(onProgress);
    adbRef.current = adb;

    try {
      setDeviceStatus('connecting');
      await adb.requestDevice();
      setDeviceStatus('connected');

      const model = await adb.getProp('ro.product.model');
      setDeviceInfo({ model: model || '未知型号', serial: adb.serial || '' });

      // 监听 ADB 传输层断开（设备重启/USB 异常/拔线），仅对当前实例生效
      adb.adbInstance?.disconnected.then(() => {
        if (adbRef.current === adb) handleConnectionLost();
      }).catch(() => {});

      // 自动认证
      setLog(prev => [...prev, '[info] 正在密码认证…']);
      await adb.authPassword();
      setLog(prev => [...prev, '[success] 密码认证完成']);

    } catch (e) {
      const rawMsg = e instanceof Error ? e.message : String(e);
      let msg = rawMsg;
      if (rawMsg.includes('busy') || rawMsg.includes('occupied') || rawMsg.includes('claimed') || rawMsg.includes('Interface')) {
        msg = 'USB 接口被占用 — 拔线重插，或执行: adb kill-server';
      } else if (rawMsg.includes('not found') || rawMsg.includes('No device')) {
        msg = '未检测到设备 — 确认 OTG 线已连接，ADB 已开启';
      }
      setDeviceStatus('error');
      setError(msg);
      setLog(prev => [...prev, `[error] ${msg}`]);
      // 半初始化的实例不能留着：市场/OTA 页会拿它当可用连接继续用，
      // 后续报错信息与真实原因错位。
      adbRef.current = null;
      await adb.disconnect().catch(() => {});
    }
  };

  /** 断开连接 */
  const handleDisconnect = async () => {
    if (connMode === 'usb') {
      // 先摘掉 ref，避免 disconnected promise 把主动断开误判为意外掉线
      const adb = adbRef.current;
      adbRef.current = null;
      await adb?.disconnect();
    } else {
      disconnectSSH();
    }
    deviceStatus !== 'idle' && setDeviceStatus('idle');
    setDeviceInfo(null);
  };

  /** SSH 连接（override 可显式指定主机/端口/密码，用于自动连接） */
  const handleSshConnect = async (
    override?: { host?: string; port?: string; password?: string }
  ): Promise<boolean> => {
    const host = override?.host ?? sshHost;
    const port = override?.port ?? sshPort;
    const password = override?.password ?? sshPassword;
    if (!host) return false;
    setShowSshPanel(false);
    setDeviceStatus('connecting');
    setError(null);
    setLog(prev => [...prev, `[info] 连接 SSH ${host}:${port}…`]);
    try {
      const pw = password ? `&password=${encodeURIComponent(password)}` : '';
      const proxyUrl = `ws://${window.location.host}/ws/ssh?target=${host}:${port}${pw}`;
      setLog(prev => [...prev, `[info] 代理地址: ws://${window.location.host}/ws/ssh?target=${host}:${port}&password=***`]);
      await connectSSHProxy(proxyUrl);
      setDeviceStatus('connected');
      setDeviceInfo({ model: 'SSH', serial: `${host}:${port}` });
      setLog(prev => [...prev, `[success] SSH 已连接 ${host}`]);
      return true;
    } catch (e) {
      const rawMsg = e instanceof Error ? e.message : String(e);
      let msg = rawMsg;
      if (rawMsg.includes('WebSocket') || rawMsg.includes('connect') || rawMsg.includes('refused')) {
        msg = `SSH 连接失败 — 确认:\n1.词典笔 SSH 已开启\n2.IP 地址正确\n(${rawMsg})`;
      }
      setDeviceStatus('error');
      setError(msg);
      setLog(prev => [...prev, `[error] SSH 连接失败: ${msg}`]);
      return false;
    }
  };

  /** 从「开启 SSH」页一键连接：填入设备 IP/密码 → 连接 → 成功后切到 SSH 模式并断开 USB */
  const autoConnectSSH = async (host: string, password: string) => {
    setSshHost(host);
    setSshPort('22');
    setSshPassword(password);
    const ok = await handleSshConnect({ host, port: '22', password });
    if (ok) {
      setConnMode('ssh');
      // 已不需要 USB；先摘 ref 再断开，避免 disconnected 回调误判为意外掉线
      if (adbRef.current) {
        const a = adbRef.current;
        adbRef.current = null;
        await a.disconnect().catch(() => {});
      }
      goTab('files');
    }
  };

  /** 快速更新：选择 .so 文件后自动推送 */
  const handleSoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const data = new Uint8Array(reader.result as ArrayBuffer);
      setUpdateSo(data);
      setUpdateSoName(file.name);
      const logMsg = `[info] 已加载: ${file.name} (${(data.length / 1024).toFixed(0)}KB)`;
      setLog(prev => [...prev, logMsg]);

      // 设备已连接时自动推送（PenMods 安装仅支持 USB）
      if (adbRef.current && deviceStatus === 'connected' && connMode === 'usb') {
        setLog(prev => [...prev, '[info] 正在推送…']);
        try {
          await adbRef.current.pushFile(data, '/userdata/PenMods/libPenMods.so');
          setLog(prev => [...prev, '[success] 推送完成，重启词典笔即可生效']);
        } catch (e) {
          setLog(prev => [...prev, `[error] 推送失败: ${e instanceof Error ? e.message : String(e)}`]);
        }
      }
    };
    reader.readAsArrayBuffer(file);
  };

  /** 拉取 Lyrecoul/PenMods 最新 Release 与组件清单 */
  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const rel = await fetchLatestRelease();
      setRelease(rel);
      if (!rel.catalogAsset) throw new Error('最新 Release 里没有 components.json');
      const items = await fetchCatalog(rel.catalogAsset, deviceInfo?.model);
      setCatalog(items);
      setSelectedComps(prev => {
        const next = new Set([...prev].filter(id => items.some(c => c.id === id)));
        if (!next.has('core')) next.add('core');
        return next;
      });
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : String(e));
    } finally {
      setCatalogLoading(false);
    }
  }, [deviceInfo?.model]);

  useEffect(() => { void loadCatalog(); }, [loadCatalog]);

  const toggleComp = (id: string) => {
    const comp = catalog.find(c => c.id === id);
    if (comp?.required) return;
    setSelectedComps(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** 拖入 / 选择自己的 PenMods 相关文件 */
  const acceptManualFile = async (file: File) => {
    setManualError(null);
    try {
      const bundle = await analyzeManualFile(file);
      if (bundle.kind === 'unknown') {
        setManual(null);
        setManualError(`没认出 ${file.name}。支持：update_vX.zip（官方完整包）、组件 zip（libPenMods.so / FFmpegPlayer / models）、老式安装包（含 patch.sh + misc/）、单个 .so`);
        return;
      }
      setManual(bundle);
      setLog(prev => [...prev, `[info] 识别到 ${file.name}：${manualKindText(bundle)}`]);
    } catch (e) {
      setManual(null);
      setManualError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void acceptManualFile(file);
  };

  const handlePickManual = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void acceptManualFile(file);
    e.target.value = '';
  };

  /** 下载并校验一个组件 */
  const fetchComponentPayload = async (comp: ComponentOption): Promise<ComponentPayload> => {
    setLog(prev => [...prev, `[info] 下载 ${comp.name} ${comp.version}（${formatSize(comp.size)}）…`]);
    const data = await downloadAsset(comp.download, pct => setProgress(Math.round(pct * 0.35)));
    const actual = await sha256Hex(data);
    if (comp.sha256 && actual !== comp.sha256) {
      throw new Error(`${comp.name} 校验失败：sha256 与清单不一致，已停止安装`);
    }
    setLog(prev => [...prev, `[success] ${comp.name} ${comp.version} 已下载并校验通过（${formatSize(data.length)}）`]);
    return { comp, data, sha256: actual };
  };

  /** 开始安装 */
  const handleInstall = async () => {
    setError(null);
    setStep('installing');
    setLog([]);
    setProgress(0);

    // PenMods 安装仅支持 USB
    const adb = adbRef.current;
    if (connMode === 'ssh' || !adb) {
      setError('PenMods 安装仅支持 USB 模式，请切换到 USB 并连接设备');
      setStep('error');
      return;
    }

    const onState = (state: InstallState) => {
      setProgress(state.progress);
      setLog(state.log);
    };
    const installer = new Installer(adb, onState);
    installerRef.current = installer;

    try {
      const hasHelper = await hasUpdater(adb);

      // 手动拖入的文件优先
      if (manual) {
        const file = new Uint8Array(await manual.file.arrayBuffer());
        if (manual.kind === 'so') {
          await adb.pushFile(manual.data!, '/userdata/PenMods/libPenMods.so');
          setLog(prev => [...prev, '[success] 推送完成，重启词典笔即可生效']);
          setStep('done');
          return;
        }
        if (manual.kind === 'update') {
          await installer.install({
            mode: 'updater',
            components: [],
            bootstrap: { name: manual.fileName, data: file },
            reboot: true,
          });
          setStep('done');
          return;
        }
        if (manual.kind === 'component') {
          const comp: ComponentOption = {
            id: manual.componentId || 'core',
            name: manual.fileName,
            description: '手动拖入的组件包',
            version: '0.0.0',
            size: file.length,
            sha256: '',
            md5: '',
            download: `https://manual.invalid/${encodeURIComponent(manual.fileName)}`,
            note: '手动导入',
          };
          const payload: ComponentPayload = { comp, data: file, sha256: await sha256Hex(file) };
          if (hasHelper) {
            await installer.install({ mode: 'updater', components: [payload], reboot: true });
          } else {
            const libs = await extractCoreLibs(file);
            const legacyFiles: InstallFile[] = [
              ...getInstallFiles().filter(f => selectedCert || f.name !== 'CA.zip'),
              ...libs.map(l => ({ name: l.name, data: l.data, remotePath: `/userdata/PenMods/${l.name}` })),
            ];
            await installer.install({ mode: 'legacy', components: [], legacyFiles, certs: selectedCert });
          }
          setStep('done');
          return;
        }
        // legacy：老式自定义包，直接按包内文件推
        const JSZip = (await import('jszip')).default;
        const zip = await JSZip.loadAsync(file);
        const parsed = await getInstallFilesFromZip(zip);
        const legacyFiles: InstallFile[] = [
          ...getInstallFiles().filter(f => selectedCert || f.name !== 'CA.zip'),
          ...parsed.files,
        ];
        setLog(prev => [...prev, `[info] 老式安装包：${parsed.files.length} 个文件${parsed.warnings.length ? `，${parsed.warnings.length} 个警告` : ''}`]);
        await installer.install({ mode: 'legacy', components: [], legacyFiles, certs: selectedCert });
        setStep('done');
        return;
      }

      // 在线安装
      const selected = catalog.filter(c => selectedComps.has(c.id));
      if (!selected.length) throw new Error('至少选择一个组件');

      const payloads: ComponentPayload[] = [];
      for (const comp of selected) {
        payloads.push(await fetchComponentPayload(comp));
      }

      if (hasHelper) {
        setLog(prev => [...prev, '[info] 检测到 PenMods 更新启动器，按组件暂存安装']);
        await installer.install({ mode: 'updater', components: payloads, reboot: true });
      } else {
        setLog(prev => [...prev, '[info] 设备还没有 PenMods 更新启动器，按首次安装流程推库 + 打补丁']);
        const core = payloads.find(p => p.comp.id === 'core');
        if (!core) throw new Error('首次安装必须先装主程序');
        const libs = await extractCoreLibs(core.data);
        const extra = payloads.filter(p => p.comp.id !== 'core');
        if (extra.length) {
          setLog(prev => [...prev, `[warn] 首次安装只能装主程序；${extra.map(p => p.comp.name).join('、')} 会在设备重启后可以单独安装`]);
        }
        const legacyFiles: InstallFile[] = [
          ...getInstallFiles().filter(f => selectedCert || f.name !== 'CA.zip'),
          ...libs.map(l => ({ name: l.name, data: l.data, remotePath: `/userdata/PenMods/${l.name}` })),
        ];
        await installer.install({ mode: 'legacy', components: [], legacyFiles, certs: selectedCert });
      }
      setStep('done');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      setStep('error');
    }
  };

  /** 卸载 PenMods（只移除 Mod，不清除用户数据） */
  const handleUninstall = async () => {
    if (!confirm('确定要卸载 PenMods 吗？\n\n将恢复原版应用并删除 Mod 文件，不会清除词典笔的个人数据。')) return;

    // PenMods 卸载仅支持 USB
    const adb = adbRef.current;
    if (connMode === 'ssh' || !adb) { setError('PenMods 卸载仅支持 USB 模式'); return; }

    // 以前全程只写 setLog，而日志区只在安装流程里渲染，
    // 卸载的进度和失败用户完全看不见 —— 改用独立的提示区。
    setNotice({ kind: 'info', text: '开始卸载 PenMods…' });
    try {
      await adb.shellCommand('mount -o remount,rw /');

      setNotice({ kind: 'info', text: '正在恢复原版应用…' });
      const bakResult = await adb.shellCommand('mv /oem/YoudaoDictPen/output/YoudaoDictPen.original_bak /oem/YoudaoDictPen/output/YoudaoDictPen 2>&1');
      if (/No such file|cannot stat|cannot access/i.test(bakResult || '')) {
        throw new Error('找不到原版应用备份（YoudaoDictPen.original_bak），设备可能未安装过 PenMods 或备份已被清理');
      }

      setNotice({ kind: 'info', text: '正在删除 Mod 文件…' });
      await adb.shellCommand('rm -rf /userdata/PenMods');
      await adb.shellCommand('rm -f /usr/bin/patchelf');

      setNotice({ kind: 'info', text: '正在重启设备…' });
      await adb.reboot();
      setNotice({ kind: 'success', text: '卸载完成，设备正在重启' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNotice({ kind: 'error', text: '卸载失败: ' + msg });
    }
  };

  /** 重置 */
  const handleReset = () => {
    setStep('idle');
    setError(null);
    setLog([]);
    setProgress(0);
  };

  // 市场/OTA 页面统一使用的设备连接（SSH 模式现取现用，USB 模式复用 ADB 管理器）
  // SSH 连接对象必须缓存：下游 `useEffect(() => refreshInstalled(), [conn])` 依赖它，
  // 每次渲染新建对象会变成 渲染→拉取→setState→渲染 的死循环（把设备 IO 打满）。
  const sshConn = useMemo(
    () => createSSHConnection(),
    // 这几个 state 变了才需要换连接；createSSHConnection 本身无参数，靠模块内状态
    [connMode, sshHost, sshPort, sshPassword],
  );
  const deviceConn: DeviceConnection | null = connMode === 'ssh' ? sshConn : adbRef.current;

  /** 侧边栏导航按钮（窄窗口下只显示图标，靠 title 做悬浮提示） */
  const renderNavTab = (tab: NavTab) => {
    const TabIcon = tab.icon;
    const active = activeTab === tab.id;
    return (
      <button key={tab.id} onClick={() => goTab(tab.id)} title={tab.label}
        className={`group relative flex w-full items-center gap-2.5 rounded-full px-2 py-1.5 text-[13px] md:px-3 ${
          active
            ? 'bg-[#ccecf7] font-semibold text-[#00a1d6]'
            : 'font-medium text-[#5e6570] hover:bg-[#f4fbfe] hover:text-[#00a1d6]'
        }`}
      >
        <span className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full ${
          active
            ? 'bg-white text-[#00a1d6] shadow-[0_2px_6px_rgba(0,161,214,0.18)]'
            : 'bg-[#f1f3f8] text-[#6b7280] group-hover:bg-[#ccecf7] group-hover:text-[#00a1d6]'
        }`}>
          <TabIcon className="h-[17px] w-[17px]" />
        </span>
        <span className="hidden truncate md:block">{tab.label}</span>
        {active && <span className="ml-auto hidden h-1.5 w-1.5 flex-shrink-0 rounded-full bg-[#00a1d6] md:block" />}
      </button>
    );
  };

  const currentTab = ALL_TABS.find(t => t.id === activeTab) || ALL_TABS[0];
  const connLabel = deviceStatus === 'connected'
    ? (connMode === 'ssh' ? `SSH ${sshHost || ''}`.trim() : (deviceInfo?.model || deviceInfo?.serial || '设备已连接'))
    : deviceStatus === 'connecting' ? '正在连接…' : '尚未连接设备';

  return (
    <div className="relative flex min-h-screen">
      {/* 左侧边栏：品牌 + 导航 + 连接状态。窗口变窄时自动收成图标条 */}
      <aside className="sticky top-0 z-30 flex h-screen w-[68px] flex-shrink-0 flex-col border-r border-[#eef0f5] bg-white md:w-[236px]">
        <div className="flex h-[72px] items-center gap-3 px-3.5 md:px-5">
          <div className="flex-shrink-0">
            <svg viewBox="0 0 48 48" className="h-[38px] w-[38px] drop-shadow-[0_6px_12px_rgba(0,161,214,0.3)]">
              <defs>
                <linearGradient id="brandGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#6fd0ee" />
                  <stop offset="55%" stopColor="#19add9" />
                  <stop offset="100%" stopColor="#14b2dd" />
                </linearGradient>
              </defs>
              <rect width="48" height="48" rx="14" fill="url(#brandGrad)" />
              <path d="M24 11.5c-1.2 0-2.3.8-2.8 2L15.4 30c-.4 1 0 2.2.9 2.8l7.2 4.9c.3.2.7.3 1 .3s.7-.1 1-.3l7.2-4.9c.9-.6 1.3-1.8.9-2.8l-5.8-16.5c-.5-1.2-1.6-2-2.8-2Z" fill="#fff" fillOpacity="0.94" />
              <path d="M20.6 28.6c-.3 0-.5-.3-.4-.6l3.4-9.8c.05-.13.2-.22.4-.22s.35.09.4.22l3.4 9.8c.1.3-.1.6-.4.6h-6.8Z" fill="#19add9" fillOpacity="0.85" />
              <line x1="24" y1="25.5" x2="24" y2="36" stroke="#fff" strokeWidth="1.4" strokeOpacity="0.45" />
            </svg>
          </div>
          <div className="hidden min-w-0 md:block">
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-[#38414f]">{BRAND.appName}</h1>
            <p className="truncate text-[11px] text-[#8a92a0]">{BRAND.tagline}</p>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 pb-3 md:px-3.5">
          <p className="hidden px-2.5 pb-1.5 pt-1 text-[10px] font-semibold tracking-[0.16em] text-[#9aa2b0] md:block">常用功能</p>
          <div className="space-y-1">{TABS_MAIN.map(renderNavTab)}</div>
          <p className="hidden px-2.5 pb-1.5 pt-4 text-[10px] font-semibold tracking-[0.16em] text-[#9aa2b0] md:block">工具</p>
          <div className="space-y-1">{TABS_TOOLS.map(renderNavTab)}</div>
        </nav>

        <div className="space-y-2 border-t border-[#eef0f5] p-2.5 md:p-3.5">
          <div className="glass-soft hidden rounded-2xl px-3 py-2.5 md:block">
            <div className="flex items-center gap-2">
              <span className={`status-dot ${deviceStatus === 'connected' ? 'online' : deviceStatus === 'error' ? 'error' : 'offline'}`} />
              <span className="text-[11px] font-medium text-[#4c5563]">设备连接</span>
              <span className="ml-auto rounded-full bg-white px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[#5e6570]">{connMode}</span>
            </div>
            <p className="mt-1.5 truncate text-[11px] text-[#8a92a0]" title={connLabel}>{connLabel}</p>
          </div>
          {step !== 'idle' && (
            <button onClick={handleReset} title="重置"
              className="flex w-full items-center justify-center gap-2 rounded-xl px-2 py-2 text-xs text-[#5e6570] transition-colors hover:bg-[#f3fafd] hover:text-[#38414f] md:justify-start md:px-2.5">
              <IconRefresh className="h-[16px] w-[16px] flex-shrink-0" />
              <span className="hidden md:block">重置安装状态</span>
            </button>
          )}
        </div>
      </aside>

      {/* 右侧：顶栏 + 页面内容 */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-[#eef0f5] bg-white/95 backdrop-blur-xl">
          <div className="flex min-h-[64px] flex-wrap items-center gap-2 px-5 py-2.5 md:px-8">
            <div className="mr-auto min-w-0">
              <h2 className="truncate text-[15px] font-semibold tracking-tight text-[#38414f]">{currentTab.label}</h2>
              <p className="hidden truncate text-[11px] text-[#8a92a0] sm:block">{TAB_DESC[activeTab]}</p>
            </div>

            {/* 连接模式切换 — 始终显示 */}
            <div className="segmented mr-1">
              <button onClick={() => {
                if (connMode !== 'usb' && deviceStatus === 'connected') handleDisconnect();
                setConnMode('usb');
              }} className={connMode === 'usb' ? 'active' : ''}>
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="7" y="2" width="10" height="6" rx="1.5"/><line x1="12" y1="8" x2="12" y2="14"/><path d="M16 14H8a1 1 0 0 0-1 1v3a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1z"/><circle cx="12" cy="20" r="1"/></svg>
                USB
              </button>
              <button onClick={() => {
                if (connMode !== 'ssh' && deviceStatus === 'connected') handleDisconnect();
                setConnMode('ssh');
              }} className={connMode === 'ssh' ? 'active' : ''}>
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2" strokeLinecap="round"/></svg>
                SSH
              </button>
            </div>

            {deviceStatus === 'connected' ? (
              <div className="flex items-center gap-1.5 rounded-full border border-[#e8ebf1] bg-white py-1 pl-3 pr-1 shadow-sm backdrop-blur">
                <span className="status-dot online" />
                <span className="max-w-[11rem] truncate text-xs text-[#4c5563]">
                  {connMode === 'ssh' ? `SSH ${sshHost}` : (deviceInfo?.serial || '已连接')}
                </span>
                <button onClick={handleDisconnect}
                  className="rounded-full px-2.5 py-1 text-[11px] text-[#5e6570] transition-colors hover:bg-[#f0f8fc] hover:text-[#38414f]">断开</button>
              </div>
            ) : connMode === 'ssh' ? (
              <div className="relative">
                <button onClick={() => setShowSshPanel(p => !p)}
                  className="btn btn-primary btn-sm">
                  <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2" strokeLinecap="round"/></svg>
                  SSH 连接
                  <svg className={`h-3 w-3 transition-transform ${showSshPanel ? 'rotate-180' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                {showSshPanel && (
                  <div className="fixed inset-0 z-10" onClick={() => setShowSshPanel(false)} />
                )}
                {showSshPanel && (
                  <div className="glass-strong absolute right-0 top-full z-30 mt-2.5 w-[300px] rounded-2xl p-4">
                    <div className="space-y-3">
                      <div>
                        <label className="mb-1 block text-[10px] font-medium tracking-wide text-[#8a92a0]">主机名 (IP)</label>
                        <input value={sshHost} onChange={e => setSshHost(e.target.value)}
                          placeholder="192.168.x.x" autoFocus
                          className="w-full px-3 py-2 font-mono text-sm" />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="mb-1 block text-[10px] font-medium tracking-wide text-[#8a92a0]">端口</label>
                          <input value={sshPort} onChange={e => setSshPort(e.target.value)}
                            className="w-full px-3 py-2 font-mono text-sm" />
                        </div>
                        <div>
                          <label className="mb-1 block text-[10px] font-medium tracking-wide text-[#8a92a0]">密码</label>
                          <div className="relative">
                            <input value={sshPassword} onChange={e => setSshPassword(e.target.value)}
                              type={showPassword ? 'text' : 'password'}
                              placeholder="CherryYoudao"
                              className="w-full px-3 py-2 pr-8 font-mono text-sm" />
                            <button type="button" onClick={() => setShowPassword(v => !v)}
                              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-[#8a92a0] hover:text-[#38414f]">
                              {showPassword ? (
                                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M3 3l18 18M10.6 10.7a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c7 0 11 7 11 7a18 18 0 0 1-3.2 4.2M6.1 6.2A18 18 0 0 0 1 12s4 7 11 7c1.5 0 3-.3 4.3-.9"/></svg>
                              ) : (
                                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                      <p className="text-[10px] leading-relaxed text-[#8a92a0]">
                        默认用户名 <code className="rounded bg-white px-1 py-0.5 font-mono text-[#4c5563]">root</code>，需先在设备上开启 SSH 与开机自启
                      </p>
                      {deviceStatus === 'error' && (
                        <p className="rounded-xl border border-[#f6d5d5] bg-[#fdeeee] px-2.5 py-1.5 text-[10px] text-[#cf4a4a]">{error}</p>
                      )}
                      {deviceStatus === 'connecting' ? (
                        <div className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#e8f6fb] py-2.5 text-xs text-[#5e6570]">
                          <svg className="h-3.5 w-3.5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10" opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" strokeLinecap="round"/></svg>
                          连接中…
                        </div>
                      ) : (
                        <button onClick={() => handleSshConnect()} disabled={!sshHost}
                          className="btn btn-primary w-full py-2.5 text-xs">
                          连接 SSH
                        </button>
                      )}
                      <p className="text-center text-[10px] text-[#9aa2b0]">已内置 SSH 代理，无需额外启动</p>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button onClick={handleConnect} disabled={deviceStatus === 'connecting'}
                className="btn btn-primary btn-sm">
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"><rect x="7" y="2" width="10" height="6" rx="1.5"/><line x1="12" y1="8" x2="12" y2="14"/><path d="M16 14H8a1 1 0 0 0-1 1v3a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1z"/><circle cx="12" cy="20" r="1"/></svg>
                {deviceStatus === 'connecting' ? '连接中…' : 'USB 连接'}
              </button>
            )}
          </div>
          {/* 连接错误提示 — 独立一行，不挤压标签 */}
          {error && deviceStatus === 'error' && (
            <div className="px-5 pb-2.5 md:px-8">
              <div className="flex items-center gap-2 rounded-xl border border-[#f6d5d5] bg-[#fdeeee] px-3 py-1.5 text-[11px] text-[#cf4a4a]">
                <span>⚠</span>
                <span className="flex-1">{error}</span>
                <button onClick={() => setError(null)} className="flex-shrink-0 text-[#8a92a0] hover:text-[#5e6570]">✕</button>
              </div>
            </div>
          )}
        </header>

        <main className={`mx-auto w-full flex-1 px-5 py-6 md:px-8 md:py-7 ${activeTab === 'video' ? 'max-w-[1200px]' : 'max-w-3xl'}`}>

        <KeptTab tab="penmods" active={activeTab === 'penmods'} mounted={mountedTabs}>
        <>
        {/* PenMods 安装仅支持 USB */}
        {connMode === 'ssh' && (
          <div className="flex items-center gap-2 text-xs text-[#d98a1f] bg-[#fff5e2] border border-[#f6e0b8] rounded-xl px-4 py-3">
            <span>⚠</span>
            <span className="flex-1">PenMods 安装/卸载/快速更新仅支持 <b>USB</b> 模式。请切换顶部连接为 USB。</span>
            <button onClick={() => setConnMode('usb')}
              className="btn btn-primary btn-xs flex-shrink-0">切到 USB</button>
          </div>
        )}
        {/* ===== 步骤指示器 ===== */}
        <div className="flex items-center gap-0">
          {[
            { id: 'package', label: '安装包', icon: IconPackage },
            { id: 'device', label: '连接设备', icon: IconUsb },
            { id: 'install', label: '执行安装', icon: IconZap },
          ].map((s, i) => {
            const isActive =
              (s.id === 'package' && step === 'idle') ||
              (s.id === 'device' && (deviceStatus === 'connected' || deviceStatus === 'connecting')) ||
              (s.id === 'install' && (step === 'installing' || step === 'done' || step === 'error'));
            const isDone =
              (s.id === 'package' && deviceInfo) ||
              (s.id === 'device' && step !== 'idle') ||
              (s.id === 'install' && (step === 'done' || step === 'error'));
            return (
              <div key={s.id} className="flex items-center gap-0 flex-1">
                <div className={`flex items-center gap-2 ${isDone ? 'text-[#0e9f7a]' : isActive ? 'text-[#00a1d6]' : 'text-[#8a92a0]'}`}>
                  <div className={`step-dot ${isDone ? 'done' : isActive ? 'active' : 'pending'}`}>
                    {isDone ? <IconCheck className="w-4 h-4" /> : <s.icon className="w-4 h-4" />}
                  </div>
                  <span className="text-xs font-medium hidden sm:inline">{s.label}</span>
                </div>
                {i < 2 && <div className="mx-3 mt-0.5 h-px flex-1 bg-[#e8ebf1]" />}
              </div>
            );
          })}
        </div>

        {/* ===== ADB 开启指南 ===== */}
        {step === 'idle' && (
          <details className="card !p-3 group">
            <summary className="text-xs font-medium text-[#5e6570] cursor-pointer select-none flex items-center gap-2">
              <svg className="w-3.5 h-3.5 text-[#8a92a0] group-open:rotate-90 transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 18 15 12 9 6"/></svg>
              如何开启词典笔 ADB 调试？
            </summary>
            <div className="mt-3 space-y-3 pl-5">
              {[
                ['打开「设置」', '在词典笔主屏幕找到并点击"设置"图标'],
                ['进入「关于」', '在设置列表中向下滑动，找到并点击"关于"'],
                ['点击「法律监管」10 次', '快速连续点击"法律监管"或"法律信息"10 次，直到屏幕提示"ADB 已开启"'],
                ['确认开启', '看到"ADB 已开启"提示即表示操作成功'],
              ].map(([title, desc], i) => (
                <div key={i} className="flex gap-3">
                  <span className="flex-shrink-0 w-6 h-6 bg-[#00a1d6] text-white rounded-full flex items-center justify-center text-[11px] font-bold">{i + 1}</span>
                  <div>
                    <div className="text-sm font-medium text-[#38414f]">{title}</div>
                    <div className="text-xs text-[#5e6570] mt-0.5">{desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}

        {/* ===== 1. 安装包：在线组件 + 手动拖入 ===== */}
        <section className="card">
          <div className="flex items-center gap-2 mb-4">
            <IconPackage className="w-4 h-4 text-[#5e6570]" />
            <h2 className="text-[14px] font-semibold tracking-tight text-[#38414f]">安装包</h2>
            {release?.tag && <span className="text-xs text-[#8a92a0]">{release.tag}</span>}
            <button
              onClick={() => void loadCatalog()}
              disabled={catalogLoading}
              className="ml-auto text-xs text-[#00a1d6] hover:underline disabled:opacity-40 flex items-center gap-1"
            >
              <IconRefresh className={`w-3.5 h-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />
              {catalogLoading ? '获取中…' : '刷新'}
            </button>
          </div>

          <p className="text-xs text-[#5e6570] mb-3">
            组件取自
            <a
              className="text-[#00a1d6] hover:underline mx-1"
              href="https://github.com/Lyrecoul/PenMods/releases"
              target="_blank"
              rel="noreferrer"
            >
              Lyrecoul/PenMods
            </a>
            最新发布，安装时实时下载并校验 sha256；安装器不再内置安装包。
          </p>

          {catalogError && (
            <div className="mb-3 text-xs text-[#cf4a4a] bg-[#fdeeee] border border-[#f6d5d5] rounded-xl px-3 py-2">
              读取组件清单失败：{friendlyFetchError(catalogError)}
            </div>
          )}

          <div className="space-y-2">
            {catalog.map(comp => {
              const checked = selectedComps.has(comp.id);
              return (
                <label
                  key={comp.id}
                  onClick={() => toggleComp(comp.id)}
                  className={`flex items-start gap-3 p-3 rounded-2xl border transition-all ${
                    checked ? 'border-[#bfe6f5] bg-gradient-to-r from-[#eaf7fc] to-white/70 shadow-[0_8px_20px_-14px_rgba(0,161,214,0.55)]' : 'border-[#eef0f5] bg-[#f7f8fb] hover:bg-[#f3fafd]'
                  } ${comp.required ? 'cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    readOnly
                    disabled={comp.required}
                    className="mt-0.5 accent-[#00a1d6]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium text-[#38414f]">{comp.name}</span>
                      <span className="text-xs text-[#8a92a0]">v{comp.version}</span>
                      <span className="text-xs text-[#8a92a0]">{formatSize(comp.size)}</span>
                      {comp.required && <span className="text-xs text-[#8a92a0]">必选</span>}
                    </div>
                    <p className="text-xs text-[#5e6570] mt-0.5">{comp.description}</p>
                  </div>
                </label>
              );
            })}
            {!catalog.length && !catalogLoading && !catalogError && (
              <p className="text-xs text-[#8a92a0]">没有可安装的组件。</p>
            )}
          </div>

          {/* 手动安装：拖入自己的文件 */}
          <div className="mt-4 pt-4 border-t border-[#e8ebf1]">
            <div className="flex items-center gap-2 mb-2">
              <IconUpload className="w-3.5 h-3.5 text-[#5e6570]" />
              <span className="text-xs font-medium text-[#5e6570]">手动安装</span>
              <span className="text-[10px] text-[#8a92a0]">把文件拖进来，或点这里选择</span>
              {manual && (
                <button
                  onClick={(e) => { e.stopPropagation(); setManual(null); setManualError(null); }}
                  className="ml-auto text-xs text-[#5e6570] hover:text-[#38414f]"
                >
                  清除
                </button>
              )}
            </div>

            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => document.getElementById('manual-input')?.click()}
              className={`rounded-2xl border-2 border-dashed px-4 py-5 text-center cursor-pointer transition-all ${
                dragging
                  ? 'border-[#00a1d6] bg-[#e8f6fb] shadow-[0_10px_24px_-16px_rgba(0,161,214,0.6)]'
                  : manual
                    ? 'border-[#8fe0c6] bg-[#ebfbf4]'
                    : 'border-[#e8ebf1] bg-[#f7f8fb] hover:border-[#7fd0ea] hover:bg-[#f3fafd]'
              }`}
            >
              <input id="manual-input" type="file" accept=".zip,.so" className="hidden" onChange={handlePickManual} />
              {manual ? (
                <div>
                  <IconCheck className="w-7 h-7 text-[#0e9f7a] mx-auto mb-1.5" />
                  <p className="text-sm font-medium text-[#38414f]">{manual.fileName}</p>
                  <p className="text-xs text-[#5e6570] mt-0.5">{manualKindText(manual)}</p>
                </div>
              ) : (
                <div>
                  <IconUpload className="w-7 h-7 text-[#8a92a0] mx-auto mb-1.5" />
                  <p className="text-sm text-[#5e6570]">
                    {dragging ? '松手即可识别' : '拖入 PenMods 安装包 / 组件包 / 动态库'}
                  </p>
                  <p className="text-[11px] text-[#8a92a0] mt-1">
                    支持 update_vX.zip、components 里的组件 zip、含 patch.sh 的老式包、libPenMods.so
                  </p>
                </div>
              )}
            </div>

            {manualError && (
              <div className="mt-2 text-xs text-[#cf4a4a] bg-[#fdeeee] border border-[#f6d5d5] rounded-xl px-3 py-2">
                {manualError}
              </div>
            )}
          </div>

          {/* 快速更新 libPenMods.so */}
          <div className="mt-4 pt-4 border-t border-[#e8ebf1]">
            <div className="flex items-center gap-2 mb-2">
              <IconUpload className="w-3.5 h-3.5 text-[#5e6570]" />
              <span className="text-xs font-medium text-[#5e6570]">快速更新</span>
              <span className="text-[10px] text-[#8a92a0]">仅推送 libPenMods.so，不需完整安装</span>
            </div>
            <div className="flex gap-2">
              <label className={`flex flex-1 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-[#e8ebf1] bg-[#f7f8fb] px-3 py-2.5 text-sm text-[#5e6570] transition-colors hover:border-[#00a1d6] hover:bg-[#f3fafd] ${connMode === 'ssh' ? 'cursor-not-allowed opacity-40' : ''}`}>
                <input type="file" accept=".so" className="hidden" onChange={handleSoUpload} disabled={connMode === 'ssh'} />
                {updateSo ? <span className="text-[#0e9f7a]">{updateSoName}</span> : <span>选择 libPenMods.so</span>}
              </label>
              {updateSo && (
                <button onClick={() => { setUpdateSo(null); setUpdateSoName(''); }}
                  className="px-3 py-2.5 text-xs text-[#5e6570] border border-[#e8ebf1] rounded-xl hover:bg-[#f6f7fb]">清除</button>
              )}
            </div>
            <p className="text-xs text-[#5e6570] mt-1.5">选择文件后自动推送，无需其他操作</p>
          </div>
        </section>

        {/* ===== 3. 安装 ===== */}
        <section className="card">
          <div className="flex items-center gap-2 mb-4">
            <IconZap className="w-4 h-4 text-[#5e6570]" />
            <h2 className="text-[14px] font-semibold tracking-tight text-[#38414f]">安装</h2>
          </div>

          {/* 安装选项 */}
          <div className="space-y-2 mb-5">
            <label className="flex items-center gap-3 p-3 bg-[#f6f7fb] rounded-xl cursor-pointer"
              onClick={() => setSelectedCert(!selectedCert)}>
              <input type="checkbox" checked={selectedCert} readOnly className="accent-[#00a1d6]" />
              <div>
                <span className="text-sm font-medium text-[#38414f]">SSL 证书</span>
                <span className="text-xs text-[#8a92a0] ml-2">首次安装时选上</span>
                <p className="text-xs text-[#5e6570]">用于 AI 助手等联网功能；已装过 PenMods 的设备可跳过</p>
              </div>
            </label>
            <p className="text-xs text-[#5e6570] px-1">
              {manual
                ? `将按手动文件安装：${manualKindText(manual)}`
                : `组件：${catalog.filter(c => selectedComps.has(c.id)).map(c => `${c.name} v${c.version}`).join('、') || '（未选择）'}`}
            </p>
          </div>

          {/* 安装按钮 */}
          {step === 'idle' && (
            <div className="flex gap-3">
              <button onClick={handleInstall} disabled={deviceStatus !== 'connected' || connMode === 'ssh'}
                className="btn btn-primary flex-1 py-3 text-sm">
                <IconZap className="w-4 h-4" />
                开始安装
              </button>
              <button onClick={handleUninstall} disabled={deviceStatus !== 'connected' || connMode === 'ssh'}
                className="btn btn-danger px-5 py-3 text-sm">
                <IconX className="w-4 h-4" />
                卸载
              </button>
            </div>
          )}
        </section>

        {/* ===== 一次性操作提示（卸载等不走安装日志区的操作）===== */}
        {notice && (
          <section className={`card flex items-start gap-3 text-sm border ${
            notice.kind === 'error'
              ? 'border-[#e05a5a] bg-[#fdeeee] text-[#cf4a4a]'
              : notice.kind === 'success'
                ? 'border-[#14a173] bg-[#ebfbf4] text-[#0d8a68]'
                : 'border-[#e8ebf1] text-[#4b5565]'
          }`}>
            <span className="flex-1">{notice.text}</span>
            <button onClick={() => setNotice(null)} className="text-xs opacity-60 hover:opacity-100">关闭</button>
          </section>
        )}

        {/* ===== 进度/日志 ===== */}
        {(step === 'installing' || step === 'done' || step === 'error') && (
          <section className="card !p-0 overflow-hidden">
            {/* 进度条 */}
            <div className="px-5 pt-4 pb-2">
              <div className="flex justify-between text-xs text-[#5e6570] mb-1.5">
                <span>
                  {step === 'installing' && (progress < 50 ? '推送文件中…' : progress < 90 ? '执行安装脚本…' : '即将重启…')}
                  {step === 'done' && '安装完成'}
                  {step === 'error' && '安装失败'}
                </span>
                <span>{progress}%</span>
              </div>
              <div className="progress-track">
                <div className={`progress-bar ${step === 'done' ? 'success' : step === 'error' ? 'error' : ''}`}
                  style={{ width: `${progress}%` }} />
              </div>
            </div>

            {/* 终端日志 */}
            <div className="border-t border-[#e8ebf1]">
              <div className="flex items-center gap-1.5 px-5 py-2 bg-[#f6f7fb] border-b border-[#e8ebf1]">
                <IconTerminal className="w-3.5 h-3.5 text-[#8a92a0]" />
                <span className="text-xs text-[#8a92a0]">输出日志</span>
              </div>
              <div ref={logRef} className="terminal max-h-[300px]" style={{ maxHeight: '300px' }}>
                <div className="text-[#5e6570] text-[10px] mb-2">{BRAND.appName} — {new Date().toLocaleString()}</div>
                {log.map((line, i) => {
                  let style = 'info';
                  if (line.includes('[success]') || line.includes('✓')) style = 'success';
                  else if (line.includes('[error]') || line.includes('✗')) style = 'error';
                  else if (line.includes('$ ')) style = 'prompt';
                  return (
                    <div key={i} className={`whitespace-pre-wrap break-all ${style}`}>
                      <span className="text-[#57616f] mr-2">{'>'}</span>
                      {line.replace(/^\[\w+\]\s*/, '')}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 完成状态 */}
            {step === 'done' && (
              <div className="px-5 py-4 bg-[#e6fbf3] border-t border-[#b3ecd9]">
                <p className="text-sm font-medium text-[#0e9f7a]">安装完成</p>
                <p className="text-xs text-[#0b7a5d] mt-1">设备正在重启。如果屏幕不可用，长按电源键关机重启即可。</p>
                <button onClick={handleReset}
                  className="mt-3 text-xs px-4 py-1.5 bg-[#0e9f7a] text-white rounded-xl hover:bg-[#0b7a5d]">
                  返回首页
                </button>
              </div>
            )}

            {step === 'error' && (
              <div className="px-5 py-4 bg-[#fdeeee] border-t border-[#f6d5d5]">
                <p className="text-sm font-medium text-[#e05a5a]">安装失败</p>
                <p className="text-xs text-[#cf4a4a] mt-1">{error}</p>
                <button onClick={handleReset}
                  className="mt-3 text-xs px-4 py-1.5 bg-[#e05a5a] text-white rounded-xl hover:bg-[#cf4a4a]">
                  返回重试
                </button>
              </div>
            )}
          </section>
        )}

        </>
        </KeptTab>
        <KeptTab tab="video" active={activeTab === 'video'} mounted={mountedTabs}>
          <VideoDownload
            device={deviceConn}
            connected={deviceStatus === 'connected'}
            onOpenSettings={() => goTab('settings')}
          />
        </KeptTab>
        <KeptTab tab="plugins" active={activeTab === 'plugins'} mounted={mountedTabs}>
          <PluginsHub
            adb={adbRef.current}
            conn={deviceConn}
            connected={deviceStatus === 'connected'}
            connectionType={connMode}
            onLog={(msg) => setLog(prev => [...prev, msg])}
          />
        </KeptTab>
        <KeptTab tab="ssh" active={activeTab === 'ssh'} mounted={mountedTabs}>
          <Shell
            adb={adbRef.current}
            connected={deviceStatus === 'connected'}
            connectionType={connMode}
            onLog={(msg) => setLog(prev => [...prev, msg])}
          />
        </KeptTab>
        <KeptTab tab="enable-ssh" active={activeTab === 'enable-ssh'} mounted={mountedTabs}>
          <EnableSSH
            adb={adbRef.current}
            connected={deviceStatus === 'connected'}
            connectionType={connMode}
            onLog={(msg) => setLog(prev => [...prev, msg])}
            onConnectSSH={autoConnectSSH}
          />
        </KeptTab>
        <KeptTab tab="ota" active={activeTab === 'ota'} mounted={mountedTabs}>
          <OtaPage
            conn={deviceConn}
            connected={deviceStatus === 'connected'}
            onLog={(msg) => setLog(prev => [...prev, msg])}
          />
        </KeptTab>
        {/* youdaoEXT 暂时隐藏
        {activeTab === 'youdaoxt' && (
          <YoudaoExt
            adb={adbRef.current}
            connected={deviceStatus === 'connected'}
            onLog={(msg) => setLog(prev => [...prev, msg])}
          />
        )}
        */}
        <KeptTab tab="settings" active={activeTab === 'settings'} mounted={mountedTabs}>
          <Settings
            connMode={connMode}
            onConnModeChange={setConnMode}
            sshHost={sshHost}
            onSshHostChange={setSshHost}
            sshPort={sshPort}
            onSshPortChange={setSshPort}
          />
        </KeptTab>
        <KeptTab tab="files" active={activeTab === 'files'} mounted={mountedTabs}>
          <div className="space-y-4">
            <FileManagerErrorBoundary>
              <FileManager
                adb={adbRef.current}
                onLog={(msg) => setLog(prev => [...prev, msg])}
                connected={deviceStatus === 'connected'}
                connectionType={connMode}
              />
            </FileManagerErrorBoundary>
            {/* 日志 */}
            {log.length > 0 && (
              <div className="card !p-0 overflow-hidden">
                <div className="flex items-center gap-1.5 px-4 py-2 bg-[#f6f7fb] border-b border-[#e8ebf1] cursor-pointer select-none" onClick={() => setLogCollapsed(!logCollapsed)}>
                  <svg className={`w-3 h-3 text-[#8a92a0] transition-transform ${logCollapsed ? '' : 'rotate-90'}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="9 18 15 12 9 6"/></svg>
                  <span className="text-xs text-[#8a92a0]">操作日志</span>
                  <span className="text-[10px] text-[#b4bbc7] ml-1">({log.length} 条)</span>
                  <button onClick={e => { e.stopPropagation(); setLog([]); }} className="ml-auto text-xs text-[#8a92a0] hover:text-[#5e6570]">清空</button>
                </div>
                {!logCollapsed && (
                  <div className="terminal max-h-[160px]" ref={logRef}>
                    <div className="text-[#5e6570] text-[10px] mb-1">File Manager</div>
                    {log.map((line, i) => (
                      <div key={i} className="whitespace-pre-wrap break-all text-[#38bdf8]">
                        <span className="text-[#57616f] mr-2">{'>'}</span>
                        {line.replace(/^\[\w+\]\s*/, '')}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </KeptTab>

      </main>

      {showDisclaimer && (
        <DisclaimerModal
          onAccept={() => setShowDisclaimer(false)}
        />
      )}

      <footer className="mt-auto px-6 py-5 text-center text-[11px] text-[#8a92a0]">
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <a href={BRAND.repo} target="_blank" rel="noopener"
            className="hover:text-[#5e6570] transition-colors flex items-center gap-1">
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/></svg>
            {BRAND.author}/PenModsInstaller-Desktop
          </a>
          <span className="text-[#b4bbc7]">·</span>
          <a href={BRAND.site} target="_blank" rel="noopener" className="hover:text-[#5e6570] transition-colors">
            在线版
          </a>
          <span className="text-[#b4bbc7]">·</span>
          <a href={BRAND.webRepo} target="_blank" rel="noopener" className="hover:text-[#5e6570] transition-colors">
            网页版源码
          </a>
          <span className="text-[#b4bbc7]">·</span>
          <a href={BRAND.upstream} target="_blank" rel="noopener"
            className="hover:text-[#5e6570] transition-colors flex items-center gap-1">
            原项目 PenUniverse/PenMods
          </a>
          <span className="text-[#b4bbc7]">·</span>
          <a href={BRAND.licenseUrl} target="_blank" rel="noopener" className="hover:text-[#5e6570] transition-colors"
            title="本项目基于 GPL-3.0 开源，修改后分发需同样开源">
            {BRAND.license}
          </a>
          <span className="text-[#b4bbc7]">·</span>
          <span>©{BRAND.year} {BRAND.author}</span>
        </div>
      </footer>
      </div>
    </div>
  );
}

export default App;
