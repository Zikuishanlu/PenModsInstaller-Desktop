import { useEffect, useRef } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import { setShellCallbacks, shellWrite } from '../../lib/ssh';
import { AdbManager } from '../../lib/adb';
import { ConnectPrompt } from '../../components/ConnectPrompt';

export interface ShellProps {
  adb: AdbManager | null;
  connected: boolean;
  connectionType: 'usb' | 'ssh';
  onLog: (msg: string) => void;
}

export function Shell({ adb, connected, connectionType }: ShellProps) {
  const termRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const cleanupRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!connected || !termRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', monospace",
      theme: { background: '#1c232e', foreground: '#d9f1fa', cursor: '#6fd3f2' },
      allowTransparency: false,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(termRef.current);
    setTimeout(() => fit.fit(), 50);
    term.write(' ');
    term.focus();
    // 等 shell 输出到达后自动覆盖占位

    terminalRef.current = term;
    fitRef.current = fit;

    const onResize = () => fit.fit();
    window.addEventListener('resize', onResize);

    // 点击触发手机键盘
    const container = termRef.current;
    const focusTerm = () => {
      const ta = term.textarea;
      if (ta) { ta.focus(); ta.click(); }
    };
    container.addEventListener('click', focusTerm);

    let cleanup = () => {
      window.removeEventListener('resize', onResize);
      container.removeEventListener('click', focusTerm);
    };

    if (connectionType === 'ssh') {
      // ── SSH 模式 ──
      setShellCallbacks(
        (data: string) => term.write(data),
        () => {
          term.write('\r\n\x1b[31m[连接已关闭]\x1b[0m\r\n');
        },
      );
      // 保存 disposable：不 dispose 的话每次进终端页都往 xterm 上再挂一个监听
      const sshData = term.onData((data) => shellWrite(data));
      const prevCleanup = cleanup;
      cleanup = () => {
        prevCleanup();
        sshData.dispose();
      };
    } else if (connectionType === 'usb' && adb) {
      // ── USB/ADB 模式 ──
      const startADBShell = async () => {
        try {
          const pty = await adb.adbInstance!.subprocess.noneProtocol.pty(['']);
          const writer = pty.input.getWriter();

          // PTY 输出 → xterm
          const reader = pty.output.getReader();
          const pump = async () => {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) term.write(value);
            }
          };
          pump();

          // xterm 输入 → PTY
          const dispose = term.onData((data) => {
            writer.write(new TextEncoder().encode(data) as any).catch(() => {});
          });

          pty.exited.then(() => {
            term.write('\r\n\x1b[31m[ADB Shell 已关闭]\x1b[0m\r\n');
          }).catch(() => {});

          cleanup = () => {
            window.removeEventListener('resize', onResize);
            container.removeEventListener('click', focusTerm);
            dispose.dispose();
            // 只关 writer 不会结束设备上的 shell：PTY 进程会一直挂着，
            // 每进一次终端页就泄漏一个。顺手取消读取循环。
            reader.cancel().catch(() => {});
            writer.close().catch(() => {});
            try { (pty as any).kill?.(); } catch { /* 已退出 */ }
          };
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          term.write(`\r\n\x1b[31mADB Shell 启动失败: ${msg}\x1b[0m\r\n`);
        }
      };
      startADBShell();
    }

    cleanupRef.current = cleanup;

    return () => {
      cleanup();
      terminalRef.current = null;
      fitRef.current = null;
      term.dispose();
    };
  }, [connected, connectionType, adb]);

  if (!connected) {
    return (
      <ConnectPrompt
        title="请先连接设备"
        desc="在顶部连接栏选择 USB 或 SSH，连上后这里会打开设备的交互式终端。"
      />
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-white/15 bg-gradient-to-br from-[#232b37] to-[#1c232e] shadow-[0_18px_44px_-22px_rgba(13,35,64,0.7)]" style={{ height: 'calc(100vh - 220px)', minHeight: '400px' }}>
      <div ref={termRef} style={{ height: '100%', width: '100%' }} />
    </div>
  );
}
