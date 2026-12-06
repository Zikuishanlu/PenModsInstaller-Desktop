import { AdbManager } from './adb';
import type { InstallFile } from './files';
import { MOD_DIR, UPDATER_PATH, buildDescriptor, type ComponentOption } from './penmods';

export type InstallPhase =
  | 'pushing-files'
  | 'installing'
  | 'rebooting'
  | 'done'
  | 'error';

export interface InstallState {
  phase: InstallPhase;
  progress: number;
  currentFile: string;
  log: string[];
}

export type InstallCallback = (state: InstallState) => void;

/** 一个已下载并校验过的组件包 */
export interface ComponentPayload {
  comp: ComponentOption;
  data: Uint8Array;
  sha256: string;
}

export interface InstallOptions {
  /**
   * updater：设备已装 PenMods 更新启动器，把组件 zip + descriptor 交给它 stage；
   * legacy：没有启动器（原厂系统首次安装），按老流程推库 + patch.sh。
   */
  mode: 'updater' | 'legacy';
  /** 要安装的组件（updater 模式下逐个 stage；legacy 模式只用 core 里的库） */
  components: ComponentPayload[];
  /** legacy 模式要推送的文件清单（CA.zip / patch.sh / misc/* 以及从 core 包拆出来的库） */
  legacyFiles?: InstallFile[];
  /** 设备上没有启动器时，先把官方完整包（update_vX.zip）跑一遍装上启动器 */
  bootstrap?: { name: string; data: Uint8Array } | null;
  /** 是否安装根证书（legacy 模式） */
  certs?: boolean;
  /** 安装完是否重启设备 */
  reboot?: boolean;
}

export class Installer {
  private adb: AdbManager;
  private onUpdate: InstallCallback;
  private log: string[] = [];

  constructor(adb: AdbManager, onUpdate: InstallCallback) {
    this.adb = adb;
    this.onUpdate = onUpdate;
  }

  private emit(phase: InstallPhase, progress: number, currentFile: string, message: string) {
    this.log.push(message);
    this.onUpdate({ phase, progress, currentFile, log: this.log });
  }

  async install(options: InstallOptions) {
    this.log = [];
    try {
      const pushes: InstallFile[] = [];
      if (options.bootstrap) {
        pushes.push({
          name: options.bootstrap.name,
          data: options.bootstrap.data,
          remotePath: `/userdisk/PenMods/bootstrap/${options.bootstrap.name}`,
        });
      }
      for (const payload of options.components) {
        const dir = stageDir(payload.comp);
        pushes.push({ name: `${payload.comp.id}.zip`, data: payload.data, remotePath: `${dir}/${payload.comp.id}.zip` });
      }
      if (options.mode === 'legacy') {
        const legacy = options.legacyFiles || [];
        pushes.push(...(options.certs === false ? legacy.filter((f) => f.name !== 'CA.zip') : legacy));
      }

      await this.pushFiles(pushes);

      // ====== 执行安装 ======
      this.emit('installing', 55, '', '正在打开交互式 Shell 会话…');
      const pty = await this.adb.adbInstance!.subprocess.noneProtocol.pty(['']);
      const session = new PtySession(pty);

      const failedSteps: string[] = [];
      const runStep = async (cmd: string, timeoutMs: number, label: string, pct: number) => {
        this.emit('installing', pct, '', `[${label}] ${cmd.substring(0, 80)}`);
        try {
          const { code, output } = await session.run(cmd, timeoutMs, (line) => {
            this.emit('installing', pct, '', '  ' + line);
          });
          if (code !== 0) {
            failedSteps.push(`${label}（退出码 ${code}）`);
            this.emit('installing', pct, '', `  ⚠ ${label} 返回 ${code}`);
            if (output.trim()) this.emit('installing', pct, '', '  ' + output.trim().split('\n').slice(-3).join('\n  '));
          }
          return code;
        } catch (e) {
          failedSteps.push(`${label}（${e instanceof Error ? e.message : String(e)}）`);
          return -1;
        }
      };

      await runStep("echo 'CherryYoudao' | auth", 30_000, '提权', 58);
      await runStep('mount -o remount,rw /', 30_000, '挂载根分区为可写', 60);

      if (options.mode === 'updater') {
        if (options.bootstrap) {
          const dir = '/userdisk/PenMods/bootstrap';
          const zip = options.bootstrap.name;
          this.emit('installing', 62, '', '设备上没有更新启动器，先安装官方完整包…');
          await runStep(
            `cd ${dir} && unzip -oq "${zip}" && sh _do_update.sh`,
            600_000,
            '安装更新启动器',
            64,
          );
        }

        let i = 0;
        for (const payload of options.components) {
          const pct = 68 + Math.round((i / Math.max(1, options.components.length)) * 26);
          i++;
          const dir = stageDir(payload.comp);
          const desc = `${dir}/${payload.comp.id}.json`;
          await this.adb.pushFile(new TextEncoder().encode(buildDescriptor(payload.comp, payload.sha256, payload.data.length)), desc);
          this.emit('installing', pct, '', `[${payload.comp.name} ${payload.comp.version}] 校验并暂存…`);
          const code = await runStep(
            `${UPDATER_PATH} stage ${desc} ${dir}/${payload.comp.id}.zip`,
            600_000,
            `暂存 ${payload.comp.name}`,
            pct,
          );
          if (code === 0) {
            this.emit('installing', pct, '', `  ✓ ${payload.comp.name} ${payload.comp.version} 已暂存，重启后生效`);
          }
        }
        await runStep(`${UPDATER_PATH} status`, 30_000, '读取更新状态', 95);
      } else {
        if (options.certs) {
          await runStep(
            'cd /userdisk && unzip -oq CA.zip && mv CA/* /etc/ssl/certs/ 2>/dev/null',
            120_000,
            '安装证书',
            66,
          );
        }
        await runStep(
          `cd ${MOD_DIR} && chmod +x patch.sh misc/init.sh misc/patchelf`,
          60_000,
          '设置执行权限',
          72,
        );
        await runStep(`cd ${MOD_DIR}/misc && ./init.sh`, 180_000, '初始化', 78);
        await runStep(`cd ${MOD_DIR} && ./patch.sh`, 300_000, '打补丁', 88);
      }

      if (failedSteps.length) {
        this.emit(
          'error',
          95,
          '',
          '安装过程中有步骤失败：' + failedSteps.join('；') + '。请检查上面的日志后重试。',
        );
        return;
      }

      if (options.reboot !== false) {
        this.emit('rebooting', 97, '', '安装完成！正在重启设备…');
        await session.write('reboot\n');
        await pty.exited.catch(() => {});
      }

      this.emit(
        'done',
        100,
        '',
        options.mode === 'updater'
          ? '组件已暂存，设备重启后生效。'
          : '安装完成！如果屏幕不可用，长按电源键关机重启即可。',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emit('error', 90, '', '❌ 安装失败: ' + message);
    }
  }

  private async pushFiles(files: InstallFile[]) {
    this.emit('pushing-files', 0, '', '开始推送文件…');
    const total = files.length;
    const failed: string[] = [];

    for (let i = 0; i < total; i++) {
      const file = files[i];
      const pct = Math.round((i / Math.max(1, total)) * 50);
      this.emit('pushing-files', pct, file.name, `[${i + 1}/${total}] ${file.name}`);

      try {
        const dir = file.remotePath.substring(0, file.remotePath.lastIndexOf('/'));
        if (dir) await this.adb.mkdir(dir);

        let data: Uint8Array;
        if (file.data) {
          data = file.data;
        } else if (file.localPath) {
          const resp = await fetch(file.localPath);
          if (!resp.ok) {
            failed.push(`${file.name}: 打包资源缺失`);
            this.emit('pushing-files', pct, file.name, '  文件不存在，跳过');
            continue;
          }
          data = new Uint8Array(await resp.arrayBuffer());
        } else {
          continue;
        }

        this.emit('pushing-files', pct, file.name, `  ${(data.length / 1024).toFixed(0)}KB`);
        await this.adb.pushFile(data, file.remotePath);
        this.emit('pushing-files', pct, file.name, '  ✓');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        failed.push(`${file.name}: ${msg}`);
        this.emit('pushing-files', pct, file.name, `  ✗ ${msg}`);
      }
    }

    // 推送失败必须中止：以前只打日志，最后照样 emit('done')，
    // 拔 U 盘/空间不足都表现为「安装成功」，用户拿到一台半装设备。
    if (failed.length) {
      throw new Error(
        `${failed.length}/${total} 个文件推送失败，已中止安装（设备上的系统文件尚未改动）：` +
          failed.slice(0, 3).join('；'),
      );
    }
  }
}

/** 组件暂存目录：/userdisk/PenMods/stage/<id>-<version> */
function stageDir(comp: ComponentOption): string {
  const safe = `${comp.id}-${comp.version}`.replace(/[^A-Za-z0-9._-]+/g, '_');
  return `/userdisk/PenMods/stage/${safe}`;
}

/**
 * 包一层交互式 PTY：写入命令，等到哨兵行（`__PM_RC_x__:<退出码>`）出现再返回。
 *
 * 之前这里是「写命令 → 死等 1500ms → 读几块输出」，而 patch.sh 自己注释写着
 * 「约1分钟」，结果脚本还在跑就发了 reboot，安装经常做到一半就被重启打断。
 * reader 只创建一次并一直复用（交互式 PTY 的输出流不会 close）。
 */
export class PtySession {
  private pty: any;
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  private buf = '';

  constructor(pty: any) {
    this.pty = pty;
    this.reader = pty.output.getReader();
  }

  async write(text: string): Promise<void> {
    const writer = this.pty.input.getWriter();
    try {
      await writer.write(new TextEncoder().encode(text) as any);
    } finally {
      writer.releaseLock();
    }
  }

  async run(
    cmd: string,
    timeoutMs: number,
    onLine?: (line: string) => void,
  ): Promise<{ code: number; output: string }> {
    const marker = '__PM_RC_' + Math.random().toString(36).slice(2, 10) + '__';
    await this.write(`${cmd}; echo "${marker}:$?"\n`);

    const decoder = new TextDecoder();
    let output = '';
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.pending) this.pending = this.reader.read();
      // 有数据就立刻处理；没有就等一小会儿再看，避免 read() 永久挂住
      const raced = await Promise.race([
        this.pending.then((v) => ({ v })),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
      ]);
      if (!raced) continue;
      this.pending = null;
      if (raced.v.done) break;
      const chunk = raced.v.value;
      if (!chunk) continue;
      const text = decoder.decode(chunk, { stream: true });
      output += text;
      this.buf += text;

      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).replace(/\r$/, '');
        this.buf = this.buf.slice(nl + 1);
        const m = new RegExp(marker + ':(\\d+)').exec(line);
        if (m) return { code: Number(m[1]), output };
        // PTY 会把刚敲进去的命令原样回显一行，跳过它
        if (line.includes(marker)) continue;
        if (onLine && line.trim()) onLine(line);
      }
    }
    throw new Error(
      `命令执行超时（${Math.round(timeoutMs / 1000)}s）：${cmd.slice(0, 60)}`,
    );
  }
}
