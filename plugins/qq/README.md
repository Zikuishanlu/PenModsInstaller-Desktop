# QQ 插件 × LLBot 配置指南

本目录下的 QQ 插件是运行在词典笔（YDP02X + PenMods）上的纯 QML 客户端。适配后默认对接 **LLBot（LuckyLilliaBot，原 LLOneBot）** 的 OneBot 11 插件提供的 HTTP 服务，不需要把插件改写成 Node.js 的 LLBot 宿主插件。

```
词典笔 QQ 插件（QML）
        │  HTTP + JSON（OneBot v11，Authorization: Bearer <Token>）
        ▼
LLBot ── OneBot 11 插件（@luckylillia-dev/plugin-onebot11）的「HTTP 服务」
        │
        ▼
NTQQ 协议插件（@luckylillia-dev/plugin-nt-protocol）── QQ 账号
```

## 1. 实现与依赖

### 词典笔侧

| 文件 | 作用 |
| --- | --- |
| `com.penmodsplugin.qq/metadata.json` | 插件清单，ID `com.penmodsplugin.qq`，入口 `Main.qml` |
| `com.penmodsplugin.qq/Main.qml` | 会话列表、聊天页、设置页、扫描/键盘/短语输入 |
| `com.penmodsplugin.qq/OneBot.js` | OneBot v11 HTTP 客户端与消息规范化（无 QML 依赖，`.pragma library`） |
| `com.penmodsplugin.qq/Keyboard.qml`、`Btn.qml` | 内置迷你键盘与按钮控件 |
| `com.penmodsplugin.qq/config.json` | 运行期配置，首次使用需填 `endpoint` 与 `token` |
| `deploy.sh` | 通过 ADB 推送插件到 `/userdisk/PenMods/plugins/com.penmodsplugin.qq/` |

- 无第三方 QML 模块、无 npm 依赖、无原生 `.so`，只使用 QML 2.12 自带的 `XMLHttpRequest`。
- 不启用 WebSocket、HTTP POST 上报或 SSE；只做 HTTP API 轮询，LLBot 侧只需启用「HTTP 服务」适配器。

插件实际调用的 OneBot 动作：

| 功能 | 动作 | 方法 |
| --- | --- | --- |
| 连接测试 / 登录信息 | `get_login_info` | GET |
| 好友列表 | `get_friend_list` | GET |
| 群列表 | `get_group_list` | GET |
| 好友历史消息 | `get_friend_msg_history`（LLBot 扩展动作） | POST |
| 群历史消息 | `get_group_msg_history` | POST |
| 发送私聊 / 群消息 | `send_private_msg` / `send_group_msg`（`auto_escape: true`） | POST |
| 撤回自己的消息 | `delete_msg` | POST |

### 电脑侧（LLBot）

- **LLBot**：Desktop / CLI / Docker / 手动运行均可；手动运行需要 Node.js ≥ 24。Desktop 版已带运行时。
- 需要登录个人 QQ 时，在 LLBot 插件市场安装并启用：
  - `@luckylillia-dev/plugin-nt-protocol`（NTQQ 协议，登录 QQ）
  - `@luckylillia-dev/plugin-onebot11`（OneBot 11 协议，提供 HTTP 服务等连接）
- 个人 QQ 登录需要签名服务 Auth Token（在 `https://auth.luckylillia.com` 获取）；仅使用 QQ 官方机器人或 Telegram 时不需要。
- LLBot 的 OneBot 11 插件**默认不启用 HTTP 服务**；HTTP 适配器默认只监听 `127.0.0.1:3000`。要让词典笔通过局域网访问，需要新建/修改 HTTP 适配器监听 `0.0.0.0` 并设置 Token。

## 2. 安装与启用步骤

### 2.1 启动 LLBot 并登录 QQ

以 Desktop 版为例：

1. 从 LLBot 官方 Release 下载并解压 Desktop 版，运行 `LuckyLillia.exe`（或按官方文档运行 CLI / Docker）。
2. 打开 WebUI（默认 `http://localhost:3080`），首次使用设置登录密码。
3. 进入「插件」页，搜索并安装 **NTQQ 协议**（`@luckylillia-dev/plugin-nt-protocol`），按提示确认信任并启用。
4. 在侧边栏「NTQQ 协议」页填入 `AUTH_TOKEN`，登录要作为机器人使用的 QQ 号，确认头像/昵称已显示在线。
5. 回到「插件」页，安装并启用 **OneBot 11**（`@luckylillia-dev/plugin-onebot11`）。它会连带安装 NTQQ 协议依赖。

> 旧版 LLOneBot 的包名/路径与现在不同，请使用上表中的 `@luckylillia-dev/...` 包。LLBot 的 OneBot 11 仅服务 NTQQ 账号，不支持 QQ 开放平台官方机器人。

### 2.2 在 LLBot 中添加 HTTP 服务适配器

WebUI 进入「OneBot 11」→「添加适配器」→ 选择「HTTP 服务」，按下表填写并启用保存：

| 字段 | 建议值 | 说明 |
| --- | --- | --- |
| 启用 / `enable` | 开 | 不开则端口不监听 |
| 监听地址 / `host` | `0.0.0.0` | 允许局域网内的词典笔访问；填 `127.0.0.1` 时词典笔连不上 |
| 端口 / `port` | `3000` | 与词典笔填写的地址端口一致 |
| Token / `token` | 一串足够长的随机字符（**必填**） | LLBot 要求监听全部地址时必须设置 Token；词典笔要填同一个值 |
| 消息格式 / `messageFormat` | `array`（推荐） | 插件同时兼容 `string`（CQ 码） |
| 上报自身消息 / `reportSelfMessage` | 关 | 插件通过历史接口判断哪些消息是自己发的 |
| 上报离线消息 / `reportOfflineMessage` | 关 | 不影响 HTTP API 拉取历史 |
| 调试模式 / `debug` | 关 | 排障时再开 |

保存后 LLBot 会把它写进 OneBot 11 插件配置的 `connect` 数组（`type` 为 `http`），由插件列表控制启用状态；不要在配置文件里另加顶层 `enable`。字段含义以 WebUI 表单为准。

> 安全提示：`0.0.0.0` + OneBot HTTP 服务等价于把 QQ 收发能力暴露在局域网内，务必设置强随机 Token；不要把 3000 端口映射到公网。

### 2.3 让词典笔能访问电脑

1. 词典笔和电脑连接同一个局域网（同一路由器 / Wi-Fi；AP 隔离或访客网络会导致互相访问不了）。
2. 查看电脑的局域网 IPv4 地址（Windows 可在 `ipconfig` 的无线/以太网适配器里查看），下文以 `<电脑IP>` 表示。
3. 在 Windows 防火墙放行 **TCP 3000** 入站（或首次启动 LLBot 弹窗时勾选「专用网络」允许）。
4. 在电脑本机先验证 HTTP 服务可用（见第 5 节），再换到词典笔配置。

### 2.4 把插件安装到词典笔

方式 A：安装器「插件市场」→ QQ → 安装。

方式 B：ADB 部署（需已安装 `adb` 并开启词典笔 ADB）：

```sh
sh plugins/qq/deploy.sh --no-restart
```

默认会推送 `metadata.json`、`Main.qml`、`Btn.qml`、`Keyboard.qml`、`OneBot.js`、`config.json` 到 `/userdisk/PenMods/plugins/com.penmodsplugin.qq/`，并覆盖设备上的 `config.json`。不想覆盖已有配置时加 `--keep-config`；想同时写入 LLBot 地址和 Token 时用环境变量（见 3.3 节）。

### 2.5 填写地址与 Token

首次打开词典笔上的 QQ 插件时，`endpoint` 为空，页面会直接进入「QQ 设置」：

1. 点「接口地址」，填写 `http://<电脑IP>:3000`（也可以只写 `<电脑IP>:3000`，插件会自动补 `http://`）。
2. 点「Access Token」，填写与 LLBot HTTP 服务完全一致的 Token。
3. 点「测试连接」，成功会提示 `连接成功：昵称 (QQ号)`。
4. 点「保存并连接」回到会话列表。

> 设置页里改的地址/Token **只在本次插件页面生命周期内有效**；关闭插件页或重启设备后恢复为 `config.json` 的值。永久生效请修改插件目录下的 `config.json`，或用 3.3 节的部署环境变量写入。

## 3. 配置项与环境变量

### 3.1 词典笔插件配置 `config.json`

位置：`/userdisk/PenMods/plugins/com.penmodsplugin.qq/config.json`（仓库内为 `plugins/qq/com.penmodsplugin.qq/config.json`）。

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `endpoint` | string | `""` | LLBot HTTP 服务地址，推荐 `http://<电脑局域网IP>:3000`；可带末尾 `/`、`?access_token=...`、`/_events` 或动作后缀，插件会自动归一化 |
| `token` | string | `""` | LLBot「OneBot 11 → HTTP 服务」里设置的 Access Token，通过 `Authorization: Bearer <Token>` 发送；LLBot 服务未设置 Token 时留空 |
| `pollInterval` | number | `5` | 聊天页轮询间隔（秒），限制 2–60；仅在聊天页且在线时轮询 |
| `historyCount` | number | `20` | 每次拉取的历史条数，限制 5–50；也用于会话列表最后一条预览（每条会话单独取 1 条） |
| `tzOffsetMinutes` | number | `480` | 时间标签的时区偏移（分钟），默认东八区 +480 |
| `quick` | string[] | 6 条预设 | 快捷短语，过滤空值后最多 30 条 |

直接编辑仓库或设备上的 `com.penmodsplugin.qq/config.json`，按上表填写字段，或使用 3.3 节的部署环境变量写入。

> 仓库自带的 `config.json` 故意保持 `endpoint`、`token` 为空，避免把个人地址与凭据提交进仓库；首次打开会引导进入设置页。

### 3.2 LLBot 侧参数与环境变量

WebUI 配置最直观；无桌面环境、Docker 或脚本部署时可用命令行 / 环境变量。下表为 LLBot 官方 OneBot 11 快捷参数：

| 命令行参数 | 环境变量 | 说明 |
| --- | --- | --- |
| `--onebot-http-host` | `ONEBOT_HTTP_HOST` | HTTP 服务监听地址，局域网访问填 `0.0.0.0` |
| `--onebot-http-port` | `ONEBOT_HTTP_PORT` | HTTP 服务端口，默认 `3000` |
| `--onebot-http-token` | `ONEBOT_HTTP_TOKEN` | HTTP 服务 Token；监听 `0.0.0.0` 时必填 |
| `--plugin` | — | 启动时安装/信任/启用插件，如 `@luckylillia-dev/plugin-onebot11` |
| `--webui-port` | `LLBOT_WEBUI_PORT` | WebUI 端口，默认 `3080` |
| — | `AUTH_TOKEN` | NTQQ 签名服务 Auth Token（`auth.luckylillia.com`） |
| — | `NTQQ_MODE` | `direct`（纯协议，默认）或 `native`（桥接官方 QQ） |
| — | `NTQQ_ACCOUNT` | 自动登录的 QQ 号 |
| — | `NTQQ_PROTOCOL` | 纯协议模拟平台，默认 `linux` |

命令行用法（在 LLBot 目录执行）：

```sh
node llbot.js --plugin @luckylillia-dev/plugin-onebot11 \
  --onebot-http-host=0.0.0.0 \
  --onebot-http-port=3000 \
  --onebot-http-token='<LLBot HTTP Token>'
```

等价的环境变量写法（Windows PowerShell 可将赋值改为 `$env:ONEBOT_HTTP_HOST="0.0.0.0"` 等）：

```sh
ONEBOT_HTTP_HOST=0.0.0.0 \
ONEBOT_HTTP_PORT=3000 \
ONEBOT_HTTP_TOKEN='<LLBot HTTP Token>' \
node llbot.js --plugin @luckylillia-dev/plugin-onebot11
```

Docker 部署用法（端口映射需包含 3000）：

```sh
docker run -d --name llbot --restart unless-stopped \
  -p 3080:3080 -p 3000:3000 \
  -v ./llbot_data:/app/llbot/data \
  -e AUTH_TOKEN='<AUTH_TOKEN>' \
  -e NTQQ_MODE=direct -e NTQQ_ACCOUNT='<QQ号>' \
  -e ONEBOT_HTTP_HOST=0.0.0.0 -e ONEBOT_HTTP_PORT=3000 -e ONEBOT_HTTP_TOKEN='<LLBot HTTP Token>' \
  linyuchen/llbot:latest --plugin @luckylillia-dev/plugin-onebot11
```

> 快捷参数 / 环境变量在 LLBot 启动时写入对应插件配置并自动启用连接；同一项同时存在时，优先级为 `--plugin-config` → 快捷参数 → 环境变量。不同 LLBot 版本参数可能有差异，以所用版本文档为准。

### 3.3 部署脚本 `deploy.sh` 的环境变量与参数

| 名称 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ADB` | env | `adb` | adb 可执行文件，可带参数，如 `ADB="adb -s <serial>"` |
| `QQ_ENDPOINT` | env | 空 | 写入 `config.json.endpoint` 的 LLBot 地址 |
| `QQ_TOKEN` | env | 空 | 写入 `config.json.token` 的 LLBot Token |
| `QQ_CONFIG` | env | 空 | 指定一个本地 JSON 文件，作为设备上的 `config.json` 推送 |
| `--no-restart` | flag | 关 | 只推送，不重启 `YoudaoDictPen` |
| `--keep-config` | flag | 关 | 保留设备现有 `config.json`，不推送配置 |
| `--help` | flag | — | 打印用法 |

配置来源优先级：`--keep-config`（不推配置）> `QQ_ENDPOINT` / `QQ_TOKEN`（以仓库 `config.json` 为底，只覆盖显式传入的字段）> `QQ_CONFIG` > 仓库 `com.penmodsplugin.qq/config.json`。

用法：

```sh
# 写入 LLBot 地址与 Token，保留 config.json 里其它字段（轮询间隔、短语等）
QQ_ENDPOINT='http://<电脑IP>:3000' QQ_TOKEN='<LLBot HTTP Token>' sh plugins/qq/deploy.sh

# 只更新代码与页面，不覆盖设备上已经调好的配置
sh plugins/qq/deploy.sh --keep-config --no-restart

# 多设备时指定序列号
ADB="adb -s <设备序列号>" sh plugins/qq/deploy.sh --no-restart
```

Token 不会在脚本输出或仓库文件中回显；临时生成的合并配置推送后会随脚本退出清理。

## 4. 适配后的使用方法

1. 打开词典笔上的 QQ 插件，标题栏右侧应显示 QQ 昵称（绿色）；显示「未连接」时点该区域可重连。
2. 「好友 / 群聊」页签浏览会话；每个会话第二行显示最后一条消息预览（自己发的带 `我:` 前缀，群聊带发言人名称/群名片）。
3. 点会话进入聊天页：
   - 打开时拉取最近 `historyCount` 条消息（旧 → 新加载，界面新消息在上）；之后每 `pollInterval` 秒轮询一次，只插入新消息并标记中途消失的消息为「已撤回」。
   - 点顶部名称/状态区域可手动重连/刷新；连续 3 次网络失败或 12 秒无响应会显示断开，点状态栏重连。
4. 输入与发送：
   - 「键盘」优先拉起宿主系统键盘（拼音 / 语音）；不可用时退回内置键盘。
   - 「扫描」拦截下一次词典笔扫描，把识别文字追加到草稿。
   - 「短语」选择预设快捷短语，填入草稿后再点「发送」。
   - 自己发送的文本以 `auto_escape: true` 发送，输入中的 `[CQ:...]` 不会被执行成 CQ 码。
5. 长按自己发送且未撤回的消息 → 底部出现确认条 → 点「撤回」调用 `delete_msg`。
6. 群聊消息优先显示群名片（LLBot `sender.card`），没有群名片时回退到 QQ 昵称；自己发送的消息靠 QQ 号判定，不依赖 `post_type`。

## 5. 验证步骤

### 5.1 先验证 LLBot HTTP 服务（在电脑上）

```sh
# 正常响应：status 为 ok、retcode 为 0，data 包含 bot 的 user_id 与 nickname
curl -s http://127.0.0.1:3000/get_login_info \
  -H "Authorization: Bearer <LLBot HTTP Token>"
```

再验证错误 Token 的返回（应为 HTTP 403 与 `token verify failed`）：

```sh
curl -i -s http://127.0.0.1:3000/get_login_info \
  -H "Authorization: Bearer <错误Token>"
```

若本机正常但词典笔连不上，用另一台同一局域网的电脑访问 `http://<电脑IP>:3000/get_login_info`（带正确 Token），确认防火墙、监听地址和局域网隔离。

### 5.2 在词典笔上验证

1. 「QQ 设置」→「测试连接」→ 应提示 `连接成功：<昵称> (<QQ号>)`。
2. 「保存并连接」→ 会话列表出现好友与群聊，且能加载最后一条预览。
3. 打开一个会话，用另一台手机/电脑发一条消息，约 5 秒内应出现在聊天页。
4. 在词典笔发送一条消息（可含 `[CQ:at,qq=all]` 字样测试转义），手机端应收到原文。
5. 长按刚发送的消息 →「撤回」，设备端应提示「已撤回」，手机端消息消失。
6. 临时改错 Token 点「测试连接」，应提示检查 LLBot Token（对应 LLBot 的 403 `token verify failed`）。

### 5.3 运行仓库内自动化测试（不依赖真实 QQ / LLBot）

在仓库根目录执行：

```sh
node plugins/qq/test/test_onebot.js          # OneBot.js 单元测试
node plugins/qq/test/test_main_logic.js      # Main.qml 页面逻辑测试（模拟 Qt / 宿主）
node plugins/qq/test/test_llbot_contract.js  # 本地 Mock LLBot HTTP 契约测试
node plugins/qq/test/qml_check.js            # QML 函数静态检查
```

其中 `test_llbot_contract.js` 会启动一个本地 HTTP 服务，按 LLBot OneBot 11 的返回结构模拟：403 `{message:"token verify failed"}`、`get_login_info` / 列表、数组消息段与短 `message_id`、`sender.card`、历史接口、发送（校验 `auto_escape`）、撤回及业务错误。

部署脚本可用 `sh -n plugins/qq/deploy.sh` 做语法检查，并按 3.3 节用法配合假 `ADB` 验证推送/配置合并。

## 6. 常见问题

**Q1：词典笔提示「连不上 …，请确认 LLBot 已启动、已启用 OneBot 11 HTTP 服务且网络可达」**

依次检查：
1. LLBot 是否运行、QQ 是否在线、OneBot 11 插件是否启用。
2. 是否真的添加并启用了「HTTP 服务」适配器（仅安装插件不会开端口）。
3. `host` 是否为 `0.0.0.0`（不是 `127.0.0.1`）；端口是否为 3000 或与填写一致。
4. 电脑 IP 是否写对（不是 `127.0.0.1` / `localhost`）；Windows 防火墙是否放行 TCP 3000；路由器是否开启 AP 隔离/访客网络。
5. 先在电脑本机执行 5.1 的 `curl`，本机都不通就是 LLBot 配置问题。

**Q2：提示「Access Token 校验失败，请检查 LLBot「OneBot 11 → HTTP 服务」的 Token」**

LLBot 在 Token 不匹配时返回 HTTP 403 `{"message":"token verify failed"}`。核对插件 `token` 与 LLBot 适配器的 `token` 是否完全一致（注意大小写、首尾空格、是否改的是另一条适配器）；如果 LLBot 未设 Token，插件就留空。不要把 `access_token` 拼在地址里，地址和 Token 分两个字段填（即使粘贴了 `?access_token=...`，插件也会剥离 query，不会拿它鉴权）。

**Q3：LLBot 保存 HTTP 适配器时报「监听全部地址时必须设置 Token」**

这是 LLBot 的保护规则：`host` 为 `0.0.0.0` / `::` 时 `token` 不能为空。填一个强随机 Token 再保存；不要为了省事把监听地址改回 `127.0.0.1`，那样词典笔无法访问。

**Q4：找不到 OneBot 11 菜单 / 提示「接口不存在」/ HTTP 404**

确认已安装并启用 `@luckylillia-dev/plugin-onebot11`；确认地址指向 HTTP 服务根路径，不要带 `/api` 等自定义前缀。插件已自动兼容末尾 `/`、`/_events`、`?access_token=...` 和误粘贴的单个动作名，但不会猜测任意反向代理前缀。

**Q5：LLBot 显示 QQ 未登录 / 提示缺少 NTQQ 协议**

OneBot 11 依赖 `@luckylillia-dev/plugin-nt-protocol`。先在插件页安装并信任 NTQQ 协议插件，在 `auth.luckylillia.com` 获取 Auth Token 并完成登录；OneBot 11 不支持 QQ 开放平台官方机器人账号。

**Q6：连接成功但历史消息为空，或发送/历史返回「接口报错 (1400)」**

- 确认会话是真实好友或已加入的群；先让对方发一条消息再打开会话。
- 确认 LLBot 与 OneBot 11 插件为较新版本（`get_friend_msg_history` 是 LLBot 扩展动作，不是所有 OneBot 实现都提供）。
- 查看 LLBot 控制台/日志里的错误详情；若为旧消息不在本地缓存，只能显示近期记录。

**Q7：发送失败，草稿还在**

插件发送失败时不会清空草稿，并弹出 `发送失败：…`。查看 LLBot 日志确认 QQ 是否被风控/离线、是否发送过快被限流；降低发送频率后重试。注意第三方协议端存在账号风控风险。

**Q8：长按撤回提示「撤回失败：…消息不存在」**

只能撤回自己发送的消息，且受 QQ 撤回时限与 LLBot 本地消息记录约束；如果该消息已不在 LLBot 的短 ID 映射里（例如重启 LLBot 后拉取很早的历史），需要刷新或重新拉取当前消息后再试。

**Q9：设置页改了地址/Token，重新打开插件又变回去了**

设置页保存只对本次页面生命周期生效，这是原有设计。请修改插件目录下的 `config.json`，或部署时传 `QQ_ENDPOINT` / `QQ_TOKEN` / `QQ_CONFIG`；改完关闭并重新打开 QQ 插件（或重启主进程）使其重新读取配置。

**Q10：`deploy.sh` 提示 `adb: command not found` 或设备不对**

安装 Android Platform Tools 并把 `adb` 加入 PATH，或通过 `ADB="/path/to/adb -s <序列号>" sh plugins/qq/deploy.sh` 指定；`adb devices` 应先能看到设备且状态为 `device`。脚本使用 `sh` 运行，Windows 可在 Git Bash / WSL 中执行。

**Q11：部署后设备上的配置被覆盖了**

默认会推送仓库的 `config.json`（其中 `endpoint`/`token` 为空）。之后请用 `QQ_ENDPOINT`/`QQ_TOKEN` 或 `QQ_CONFIG` 部署，或加 `--keep-config` 只更新代码文件。

**Q12：还兼容 NapCat / Lagrange.OneBot / go-cqhttp 吗？**

兼容。适配层仍走标准 OneBot v11 HTTP 动作；LLBot 特有处理（403 Token 文案、群名片优先、`card`/`array` 消息形态）不影响其它协议端。只需把 `endpoint`/`token` 换成对应协议端的 HTTP 服务即可。

## 7. 安全与限制

- 本插件不做端到端加密：地址、Token、消息内容都在局域网 HTTP 中传输，请只在可信局域网使用，不要把 LLBot HTTP 端口暴露到公网。
- 插件只轮询 HTTP API，不消费 LLBot 的事件上报；新消息延迟取决于 `pollInterval`（最低 2 秒）。
- 受词典笔 320×170 屏幕与纯文本界面限制，图片/语音/视频/卡片只显示 `[图片]` 等占位文本，不支持发送富媒体；这是原有行为。
- 账号风控、登录失败、协议端版本兼容等问题由 LLBot / QQ 侧决定，请以 LLBot 官方文档为准。
