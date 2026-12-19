# PenMods 安装器（桌面版）

把 [PenMods 网页版安装器](https://pen.skdkzzx.dpdns.org/) 做成 Windows 桌面程序，在原版基础上新增侧边栏布局、插件市场、OTA 更新、B站视频页与设置页。整体界面采用清爽的浅色胶囊风格（冷白浅底 + 白色胶囊容器 + 淡青蓝激活态，主色 B站蓝 #00a1d6）；视频页（Bili 放映厅）把发现、播放、下载与网页版自然地整合在同一套界面里。

![主界面](docs/screenshots/sidebar.png)

## 相关链接

- 本项目源码：<https://github.com/Zikuishanlu/PenModsInstaller-Desktop>
- 在线版：<https://pen.skdkzzx.dpdns.org/>
- 网页版上游：[skdkzzx/PenModsInstaller](https://github.com/skdkzzx/PenModsInstaller)
- 设备端内核：[PenUniverse/PenMods](https://github.com/PenUniverse/PenMods)（安装包取自 [Lyrecoul/PenMods](https://github.com/Lyrecoul/PenMods) 的最新 Release）
- OTA 更新包：[Lyrecoul/penmods-ota](https://github.com/Lyrecoul/penmods-ota)
- 许可证：[GPL-3.0](LICENSE)，分发要求见 [开源协议](#开源协议)
- 交流反馈：QQ `3876655271` / 邮箱 `3876655271@qq.com` / [Issues](https://github.com/Zikuishanlu/PenModsInstaller-Desktop/issues)

## 功能

| 功能 | 入口 | 说明 |
| --- | --- | --- |
| PenMods 安装 / 卸载 | 侧边栏 → PenMods 安装 | 组件可选，安装时在线下载并做 sha256 校验 |
| 插件市场 | 插件安装 → 插件市场 | 浏览内置清单，一键安装 |
| 本地插件安装、终端、文件管理、开启 SSH | 侧边栏 | 网页版原有功能全部保留 |
| OTA 更新 | 侧边栏 → OTA 更新 | 一键更新设备端 PenMods 运行时 |
| 视频（B站） | 侧边栏 → 视频 | 发现流与搜索、应用内原生播放、按链接下载并推送到词典笔，网页版负责登录同步与兜底 |
| 设置 | 侧边栏 → 设置 | GitHub Token、连接方式、音源、清缓存、检查更新 |

| 插件市场 | OTA 更新 | 设置 |
| --- | --- | --- |
| ![插件市场](docs/screenshots/plugin-market.png) | ![OTA](docs/screenshots/ota.png) | ![设置](docs/screenshots/settings.png) |

| 视频 · 发现 | 视频 · 在线播放 | 视频 · 下载与推送 |
| --- | --- | --- |
| ![视频发现](docs/screenshots/video-discover.png) | ![视频播放](docs/screenshots/video-player.png) | ![视频下载](docs/screenshots/video-download.png) |

## 下载

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| [PenMods-Installer-Portable-1.3.0.exe](https://github.com/Zikuishanlu/PenModsInstaller-Desktop/releases/download/v1.3.0/PenMods-Installer-Portable-1.3.0.exe) | ~93 MB | 免安装单文件，双击即用 |
| [PenMods-Installer-1.3.0-x64.exe](https://github.com/Zikuishanlu/PenModsInstaller-Desktop/releases/download/v1.3.0/PenMods-Installer-1.3.0-x64.exe) | ~102 MB | 安装版，可选目录与快捷方式 |

全部版本见 [Releases](https://github.com/Zikuishanlu/PenModsInstaller-Desktop/releases)。程序未做代码签名，Windows 提示「未知发布者」时选「仍要运行」。

## Skills 与插件

本仓库除安装器本体外，还附带一个开发用的 Skill 和一个示例插件。

### penmods-plugin-dev（Skill）

面向网易有道词典笔 YDP02X 的 PenMods 插件开发辅助 Skill，整理自 `Lyrecoul/PenMods` 的插件开发文档与源码。覆盖插件脚手架、纯 QML 页面、原生 `.so` 的 C ABI、`PluginHookAPI` 函数 Hook、`mediaSession` 媒体会话、交叉编译、部署与排障。

- 目录：[`penmods-plugin-dev/`](penmods-plugin-dev/)，详细说明见 [penmods-plugin-dev/README.md](penmods-plugin-dev/README.md)
- 安装：解压 `penmods-plugin-dev/penmods-plugin-dev.zip`（或直接复制该目录）到 `~/.workbuddy-ai/skills/`（用户级）或 `<项目>/.workbuddy-ai/skills/`（项目级）
- 常用脚本（在插件项目目录执行）：

  ```sh
  python scripts/new_plugin.py com.example.myplugin "My Plugin" --out ./plugins   # 生成脚手架（加 --with-so 含原生 SO）
  python scripts/verify_so.py build/libmyplugin.so                                 # 推送前检查 ELF
  sh scripts/deploy_plugin.sh ./plugins/com.example.myplugin                        # 部署并重启
  ```

### QQ 插件

运行在词典笔上的 QQ 客户端，纯 QML 实现，无需编译。它通过 OneBot v11 HTTP 接口收发消息，**默认适配 LLBot（LuckyLilliaBot，原 LLOneBot）的 OneBot 11 插件 HTTP 服务**，同样兼容 NapCat、Lagrange.OneBot、go-cqhttp 等协议端。

- 功能：好友 / 群会话列表、聊天页、快捷短语、长按撤回；输入支持宿主系统键盘（拼音 / 语音）、扫描录入和内置迷你键盘
- 目录：[`plugins/qq/com.penmodsplugin.qq/`](plugins/qq/com.penmodsplugin.qq/)，插件 ID 为 `com.penmodsplugin.qq`
- 安装：在安装器的「插件市场」中一键安装，或用 `sh plugins/qq/deploy.sh`（加 `--no-restart` 只推送不重启，`--keep-config` 保留设备已有配置）；插件安装到 `/userdisk/PenMods/plugins/com.penmodsplugin.qq/`
- 配置：插件内「QQ 设置」页填写 LLBot 地址（`http://<电脑IP>:3000`）与 Access Token；永久生效可修改 `config.json`，或在部署时用 `QQ_ENDPOINT` / `QQ_TOKEN` 环境变量写入
- 完整指南：见 [`plugins/qq/README.md`](plugins/qq/README.md)（LLBot 安装与启用、配置项与环境变量、使用方法、验证步骤、常见问题）

> LLBot 侧需安装并启用 NTQQ 协议与 OneBot 11 插件，并在「OneBot 11 → 添加适配器 → HTTP 服务」中监听 `0.0.0.0:3000`、设置 Token 后启用；词典笔与电脑处于同一局域网，Windows 防火墙放行 TCP 3000。LLBot 等协议端属于第三方工具，账号存在被风控的风险。

## 使用说明

### PenMods 安装包

安装器不内置安装包，安装时从 `Lyrecoul/PenMods` 最新 Release 拉取组件清单（`components.json`），每个包下载后都会校验 `sha256`。

| 组件 | 说明 | 默认 |
| --- | --- | --- |
| `core` | PenMods 主程序（运行时、文件管理器、AI 助手） | 必选 |
| `player` | 视频播放器 | 可选 |
| `mathjax` | MathJax 公式渲染 | 可选 |
| `ppocr` | PP-OCRv5 离线识别 | 可选 |

设备上已有更新启动器（`/userdata/PenMods/penmods-update`）时，安装器把组件交给它暂存，重启后生效；没有启动器时按老流程推库并执行 `patch.sh`。

**手动安装**：在「安装包」卡片的虚线框中拖入本地文件，断网时也可使用。

| 拖入的文件 | 处理方式 |
| --- | --- |
| `update_vX.zip`（官方完整包） | 先装更新启动器，再按包内 descriptor 暂存 |
| 组件 zip（`libPenMods.so`、`FFmpegPlayer/`、`mathjax-server`、`models/`） | 直接交给更新启动器暂存 |
| 老式安装包（含 `patch.sh` + `misc/`） | 按文件清单推库后执行 `patch.sh` |
| 单个 `.so` | 作为 `libPenMods.so` 直接推送 |

### 插件市场

市场只读取内置清单（`app/src/lib/market.ts` 的 `FEATURED_PLUGINS`），当前收录：

| 插件 | 仓库 |
| --- | --- |
| 电子书阅读器 | [skdkzzx/youdao-pen-reader](https://github.com/skdkzzx/youdao-pen-reader) |
| BiliPocket（B站客户端） | [Haikure/BiliPocket](https://github.com/Haikure/BiliPocket) |
| QQ 音乐 | [fjw2664658647-source/penmods-qqmusic](https://github.com/fjw2664658647-source/penmods-qqmusic) |
| QQ | 本仓库 `plugins/qq/`（见上文「QQ 插件」） |

安装器通过 GitHub API 读取仓库中的 `metadata.json` 和目录结构来安装插件。仓库根目录或一级子目录 `plugin/`、`plugins/`、`src/`、`app/`、`source/` 下有 `metadata.json` 即会被识别为插件；插件目录更深时，在清单中用 `owner/repo#目录` 指定：

```json
{
  "id": "com.reader.novel",
  "name": "电子书阅读器",
  "version": "1.4.0",
  "author": "skdkzzx",
  "description": "支持上传小说的小说阅读器",
  "icon": "file://userdisk/PenMods/plugins/novel-reader/icon.png",
  "main_qml": "main.qml",
  "main_so": "libshell_plugin.so"
}
```

安装目录名依次取 `icon` 中的 `plugins/<名字>/`、`id` 的最后一段、仓库名。想指定安装目录，把 `icon` 写成 `.../plugins/<目录名>/icon.png` 即可。想让自己的插件进入市场，带上仓库地址联系维护者。

### OTA 更新

读取 `Lyrecoul/penmods-ota` 的 `update_*.zip`，按版本排序后可一键更新到最新版，流程与官方 `_do_update.sh` 一致，更新后建议重启设备。OTA 源可在页面中更换，也支持粘贴任意 zip 直链。

### 视频（B站）

视频页（Bili 放映厅）把发现、播放、下载与网页版整合在同一套界面里，顶部统一提供搜索、链接解析、登录态与任务入口：

- **发现**：热门推荐与搜索结果的卡片流，来自 B站 公开接口（主进程完成 WBI 签名，不经浏览器跨域）；点开任意视频即可在应用内播放。
- **播放**：原生播放器直接播放 720P 及以下的视频，支持分P、清晰度切换与相关推荐；1080P 属于 DASH 双轨，需要下载后由 ffmpeg 合并观看。
- **下载**：粘贴 BV号 / av号 / 链接 / b23.tv 短链，选择画质后下载到电脑，并可一键推送到词典笔；任务队列在主进程执行，切换页面不会中断。
- **网页版**：保留内嵌 B站 页面，负责登录同步、弹幕评论、动态，以及原生播放器的兜底（分段视频、异常 CDN 等）。登录态会从网页会话自动同步为 `SESSDATA`，也可在设置中手填。

720P 及以下可匿名下载与在线播放；1080P 及以上需要登录，下载后由 ffmpeg 合并音视频。

### GitHub Token

匿名调用 GitHub API 的限额为每小时 60 次。在「设置 → GitHub 访问」填入 Personal Access Token（`public_repo` 读权限即可）可提升到 5000 次/小时。Token 只保存在本机。

## 目录结构

```
.
├── app/                         # 桌面应用：Electron + Vite/React
│   ├── electron/
│   │   ├── main.cjs             # 主进程：窗口、WebUSB 权限、启动本地服务
│   │   ├── server.cjs           # 本地服务：HTTP + /ws/ssh + /api/gh + /api/dl
│   │   ├── bili.cjs             # B站相关主进程逻辑
│   │   └── preload.cjs
│   ├── src/
│   │   ├── lib/                 # 设备连接（adb/ssh）、安装、市场、OTA、下载、B站等
│   │   │   └── branding.ts      # 品牌与链接集中配置
│   │   ├── pages/               # PluginInstall、PluginMarket、OtaPage、Settings、
│   │   │                        # VideoDownload、FileManager、Shell、EnableSSH、YoudaoExt
│   │   ├── components/
│   │   └── assets/
│   ├── public/files/            # 首次安装用的小文件（patch.sh / misc / CA.zip）
│   ├── build/icon.ico           # 应用图标（由 tools/make_icon.py 生成）
│   ├── tests/smoke.mjs          # 冒烟测试（CI 中运行）
│   └── tools/make_icon.py
├── penmods-plugin-dev/          # Skill：PenMods 插件开发
│   ├── SKILL.md                 # 主文档
│   ├── references/              # ABI、Hook、QML、mediaSession、编译部署等参考
│   ├── scripts/                 # new_plugin.py / verify_so.py / deploy_plugin.sh
│   ├── assets/plugin-template/  # 插件脚手架模板
│   └── penmods-plugin-dev.zip   # 可分发的 Skill 包
├── plugins/
│   └── qq/                      # QQ 插件（LLBot / OneBot v11 客户端，指南见 plugins/qq/README.md）
├── tools/                       # 发布辅助脚本（release notes、校验、下载预取）
├── docs/
│   ├── IMPLEMENTATION.md        # 实现原理：WebUSB/ADB、SSH 代理、安装链路、市场与 OTA
│   ├── NOTICE.md                # 开源协议、来源声明、第三方组件
│   ├── agents/
│   └── screenshots/
├── .github/workflows/build.yml  # GitHub Actions
├── AGENTS.md
├── CHANGELOG.md
└── LICENSE
```

## 开发与构建

所有命令在 `app/` 目录下执行。

```bash
npm install             # 若 npm 报 peer 解析错误，改用 --legacy-peer-deps
npm run dev             # 开发模式
npm run typecheck       # 类型检查
npm run build           # 构建前端到 app/dist
npm run dist            # 打包安装版：app/release/PenMods-Installer-<版本>-x64.exe
npm run dist:portable   # 打包免安装版：app/release/PenMods-Installer-Portable-<版本>.exe
```

打包时 electron-builder 需要下载 Electron 与 NSIS 工具链，`.npmrc` 已指向 npmmirror 镜像；网络较差时可先把 `electron-v<版本>-win32-x64.zip` 放入 `%LOCALAPPDATA%\electron-builder\Cache\electron\`。

GitHub Actions（`.github/workflows/build.yml`）：push 和 PR 会执行类型检查、冒烟测试与打包；手动触发或推送 `v*` tag 时发布 Release。

更多实现细节见 [实现原理](docs/IMPLEMENTATION.md)。

## 常见问题

**双击 exe 没反应**

1. 把 exe 移到桌面或 `D:\` 等普通目录后再运行；放在某些工作区目录下会出现进程秒退。
2. 查看启动日志 `%TEMP%\penmods-installer-boot.log`：文件不存在说明主进程未进入 JS，多为路径或杀软拦截；有 `app ready` 但没有 `window created` 说明本地服务或窗口创建失败，日志中会写明原因。

**打包后 exe 无法启动**

确认 `app.asar` 完整：

```bash
node -e "const a=require('@electron/asar');const f=a.listPackage('app/release/win-unpacked/resources/app.asar');console.log(f.length, f.some(x=>x.includes('dist/index.html')))"
```

输出 `false` 说明 asar 中缺少 `dist/`，删除 `app/release/win-unpacked` 后重新打包即可。

## 二开声明

本项目是基于以下项目的二次开发，原始版权归属各原作者：

| 部分 | 来源 |
| --- | --- |
| 网页版本体（界面、安装流程、USB/SSH 逻辑） | [skdkzzx/PenModsInstaller](https://github.com/skdkzzx/PenModsInstaller) |
| 设备端内核 PenMods（`libPenMods.so`、`patch.sh` 等） | [PenUniverse/PenMods](https://github.com/PenUniverse/PenMods) |
| OTA 更新包 | [Lyrecoul/penmods-ota](https://github.com/Lyrecoul/penmods-ota) |
| 桌面封装、插件市场、OTA 页面、设置页、安全加固与品牌文案 | Zikuishanlu（本仓库） |

## 开源协议

本项目以 **[GPL-3.0](LICENSE)** 发布。转发本程序（含打包出的 exe）时，需要：

1. 附上 [LICENSE](LICENSE) 全文，并保留原作者的版权与免责声明；
2. 同时提供完整源码；
3. 说明修改内容（在 [docs/NOTICE.md](docs/NOTICE.md) 中追加）；
4. 不得以闭源专有软件的形式再分发。

第三方组件均为 MIT 许可，清单见 [docs/NOTICE.md](docs/NOTICE.md)。

## 问题反馈

- **GitHub Issues**：<https://github.com/Zikuishanlu/PenModsInstaller-Desktop/issues>（推荐，附上日志与机型，便于他人检索）
- **QQ**：`3876655271`（请备注「PenMods」）
- **邮箱**：[3876655271@qq.com](mailto:3876655271@qq.com)

反馈问题时请附上：机型与固件版本、连接方式（USB / SSH）、卡住的步骤与日志或截图。

## 更新日志

版本变更见 [CHANGELOG.md](CHANGELOG.md)。

## 免责声明

刷机有风险，安装前请确认机型与固件版本。完整条款见 [docs/NOTICE.md](docs/NOTICE.md)。
