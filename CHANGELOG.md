# 更新日志

## v1.2.0 (2026-12-13)

新增

- **「视频」页变成 B站 客户端**：新增「浏览」模式，内嵌真正的 B站 页面（Electron `<webview>`，
  会话分区 `persist:bili`），可以刷推荐、搜索、看视频、登录；站内跳转留在窗口里，
  站外链接交给系统浏览器。
- **浏览 → 下载打通**：在页面里打开任意视频，点工具栏「下载这个视频」即带着链接跳到下载页并自动解析。
- **登录态自动同步**：浏览器里登录后，主进程从 webview 会话读 `SESSDATA` 存进本机密钥存储，
  1080P 不再需要手动去 F12 里复制 Cookie（设置页手填的方式仍然保留）。

改进

- 「浏览」「下载」两个面板常驻：切来切去不会重新加载 B站 页面。
- 下载失败/证书类报错统一翻成人话（例如代理做 TLS 中间人时会直接说清楚）。

## v1.1.5 (2026-12-06)

修复

- **组件清单与组件包下载失败**：GitHub 的 Release 资产现在会重定向到
  `release-assets.githubusercontent.com`，这个域名不在 `/api/dl` 的白名单里，
  于是「读取组件清单」和四个组件的下载全部 502。已把它加进白名单。
- **jsDelivr 上的 core 组件下载失败**：`core` 的下载地址在 `cdn.jsdelivr.net`，
  白名单里没有它（必然 403）；jsDelivr 还会 301 到 `raw.githubusercontent.com`。
  现在白名单包含 jsDelivr 四个源站，并且下载地址会自动生成镜像候选：
  jsDelivr → `fastly.jsdelivr.net` → `raw.githubusercontent.com` → GitHub 镜像，
  GitHub 资产 → `gh-proxy.com` / `ghproxy.net`。直连失败会自动换下一个，全部失败才报错。
- 下载失败时的报错会带上服务端给的具体原因（例如 `host not allowed` / `download failed`），
  不再只有「下载失败」四个字。

## v1.1.4 (2026-12-06)

新增

- **PenMods 安装包改成在线获取**：从 [Lyrecoul/PenMods](https://github.com/Lyrecoul/PenMods)
  最新 Release 读 `components.json`，按官方组件清单勾选安装 ——
  `core`（主程序，必选）、`player`（视频播放器）、`mathjax`（公式渲染）、`ppocr`（PP-OCRv5），
  每个包下载后按清单里的 `sha256` 校验。设备有更新启动器时交给它 `stage`、重启生效；
  原厂首次安装仍走推库 + `patch.sh`。
- **手动安装**：安装页可以拖入自己的文件，自动识别并安装 ——
  官方完整包 `update_vX.zip`、组件 zip、含 `patch.sh` 的老式安装包、单个 `.so`。
- 新增 `app/src/lib/penmods.ts`（Release 读取、清单解析、下载与校验、手动文件识别）。

移除

- **删掉随程序打包的 58MB 安装文件**：`public/files/` 只保留首次安装需要的
  `patch.sh`、`misc/`、`CA.zip`（约 4MB）；`libPenMods.so` 与 `Rime/` 不再内置，
  主库改为从 core 组件包里取，Rime 输入法不再随安装器分发。
- 安装界面不再有「上传 PenMods.zip」输入框（由拖拽区替代）。

## v1.1.3 (2026-12-06)

移除

- **删掉「音乐」模块**（侧边栏入口、`src/pages/Music`、`src/lib/music.ts`、设置里的音源卡片一起）：
  本地推送 / 多平台搜歌 / 歌单导入 / 我的喜欢都不再提供；本地服务顺带移除只给它用的 `/api/proxy` 转发端点
  （少一个能代理任意 http 地址的入口）。`music_*` 这几个 localStorage key 不再写入。

新增

- **插件市场改为「内置清单」模式**：市场只展示清单里的三个仓库 ——
  `skdkzzx/youdao-pen-reader`（电子书阅读器）、`Haikure/BiliPocket`（笔里哔哩）、
  `fjw2664658647-source/penmods-qqmusic`（笔上QQ音乐），不再按账号扫描全部仓库；
  清单在 `app/src/lib/market.ts` 的 `FEATURED_PLUGINS`，加减插件改这个数组即可。
  设置里随之去掉「默认市场源」输入（`setOwner`/`getOwner` 一并删除，`market_owner` 不再使用）。

- **删掉「安装包」模块**（侧边栏「安装包」入口、上传安装页、安装包市场一起）：
  连带删除 `src/pages/AppStore`、`src/pages/AppsMarket`、`src/lib/app-store.ts`，
  以及 `market.ts` 里的 `discoverApps`/`AppManifest` 和 `market-install.ts` 的 `installMarketApp`。
  以后 GitHub 仓库的 Release 附件和 `app.json` 清单都不会再被识别成安装包；
  装东西请走「插件安装」或「OTA 更新」。设置里清理本地数据也不再清 `appsHubTab`。

## v1.1.2 (2026-11-21)

修复

- **切页签不再打断正在跑的任务**：侧边栏切走只是把页面隐藏，不再卸载组件 ——
  音乐下载/推送、插件安装、安装包安装、OTA 推送、文件上传、终端会话在切换页签后继续跑，
  回到原页签能看到进度和结果（搜索词、当前目录、勾选项也不再被清空）。
  面板重新显示时会通知一次窗口尺寸变化，终端自适应新尺寸。

音乐模块重写（对齐 LX Music 的多音源体验）

- **多平台搜歌**：「在线搜歌」顶部可以选全部平台 / 网易云 / QQ 音乐 / 酷狗 / 酷我 / 咪咕；
  「全部平台」会并发查询所有配好音源的平台，合并去重后逐条标注来源，某个平台失败只影响它自己
  （失败原因单独列在结果上方）。
- **每平台独立音源**：设置 → 音乐 改成每个平台一行地址，另设一个「兜底音源」给没单独配置的平台共用；
  旧版本的单一音源地址自动当成兜底，不用重新填。
- **音质选择**：右上角可选 128k / 320k / flac / flac24bit，通过 `GET /url?id=&platform=&quality=` 传给音源。
- **去掉歌单「手动输入」**：歌单导入只保留分享链接一种方式（要批量粘歌名可以先用搜索）。
- 搜索接口新增 `platform=` 参数，歌单接口保持 `platform=&id=&url=`；文档与设置页里的接口约定同步更新。

## v1.1.1 (2026-11-21)

功能与界面

- **歌单导入改用分享链接**：「音乐 → 歌单导入」粘贴平台里「分享歌单」的整段文字即可，
  自动识别网易云、QQ 音乐、酷狗、酷我、咪咕（含 `music.163.com/#/playlist` 这类 hash 链接，
  短链没有数字 id 时把链接整体交给音源），解析交给音源的 `GET /playlist?platform=&id=&url=`；
  认不出时仍可切到「手动输入」逐行粘贴。
- **我的喜欢**：搜索、歌单里点心形即可收藏（名字 + 歌手去重，本机保存最多 500 首），
  可单曲移除、清空、一键全部推到笔上。
- 设置 → 音乐：接口约定说明补上 `/playlist`，并列出 platform 取值。

修复与加固

- 歌单解析结果同样走统一的歌曲字段兼容（`songs / playlist / data / list / items`），
  音源多包一层或少一层都能读。

## v1.1.0 (2026-11-15)

功能与界面

- **侧边栏导航**：顶部横向标签 + 「更多 ⋯」下拉改成左侧竖排侧边栏，窄窗口自动收成图标条。
- **设置页**（侧边栏 → 设置）：集中管理 GitHub Token、默认连接方式与 SSH 地址、音乐音源、清除本地设置，以及关于信息。
- **检查更新**：设置页比对桌面端本体版本与 GitHub 最新 Release，有新版本给出下载链接（不会自动下载安装）。
- **音乐模块**（侧边栏 → 音乐）：本地音乐选歌推送到笔、按自定义音源在线搜歌（试听 / 下载到笔）、歌单文本批量导入。

修复与加固（多为「看起来成功、其实失败」的静默问题）

- 安装：命令链改为按哨兵取真实退出码并配超时（提权 30s / 挂载 30s / 证书 120s / chmod 60s / init.sh 180s / patch.sh 300s），
  不再「等 1.5 秒就重启」把安装打断；推文件失败会中止并报错，不会走到 `done`。
- 应用包安装：脚本加 `set -e`，解压失败不再打印「安装完成」；`unzip` 按退出码判定，不再靠英文文本匹配。
- 插件安装：插件名与 zip 条目路径做净化与 `safeJoin` 校验，堵住命令注入和 zip slip；
  已装插件列表读取失败不再误报「一个都没装」。
- 有道扩展：写 endpoint 配置时先读原配置再合并，不再整体覆盖丢用户设置。
- 下载：206 响应按 `Content-Range` 计算总长，断流不再被当成下载完成；5xx/429 自动退避重试；请求加 30s 超时。
- 设备连接：ADB shell 加 60s/180s 超时并保证 socket 关闭；握手失败释放 USB 接口；`pushFile` 失败也 dispose sync 会话。
- SFTP：大文件上传改成分块（128KB/块，带位置），不再一次性 base64 单帧发送导致超时。
- 本地服务：Host/Origin 回环校验（防 DNS rebinding）、`/api/dl` 逐跳白名单防 SSRF、畸形 URL 返回 400、exec 输出 4MB 上限。
- 文件管理：目录切换加请求序号避免旧结果覆盖新目录；预览支持 SSH 模式并对超大文本/图片截断；上传限制 256MB；多选时不再显示只能复制一项的「复制」。

其它

- 新增零依赖冒烟测试 `app/tests/smoke.mjs`（`npm run smoke`），CI 在打包前跑一遍。
- 删除死代码：未使用的 SSHTerminal 页面、`useInstall` / `useOperations` / `ProgressDialog`。
- 新增 `AGENTS.md` 与 `docs/agents/`，记录构建命令与工程约定。

## v1.0.0

首个桌面版：Electron 封装 + 插件市场 / 安装包市场 / OTA 更新。
