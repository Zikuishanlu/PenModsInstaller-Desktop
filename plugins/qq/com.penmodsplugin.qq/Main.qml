import QtQuick 2.12
import "."
import "OneBot.js" as OneBot

// PenMods 插件页：QQ（词典笔客户端，经 OneBot v11 HTTP 接口收发消息）
//
// 宿主用 YDynamicPageStack.createPage(mainQmlUrl, ..., { pluginName: name }) 装载本文件：
//   - 创建时注入属性 pluginName（插件显示名，来自 metadata.json 的 name）
//   - 根对象若有 backButtonClicked 信号，发射后页面被 destroy()
//   - 按 Home 键释放、跳到其它页面、同一插件被再次打开时，页面都会被 destroy()
// 结论：页面是"用完即毁"的，所以这里的会话 / 定时器都只服务于本页面，并在销毁时收尾
//（特别是 keyBoard.autoSendScan 必须复位，否则会一直拦截原厂扫描）。
// 布局：Qt 逻辑分辨率 320×170 横屏。
//
// 结构：会话列表 → 聊天页（消息列表 + 草稿栏）；右上角「设置」配置 OneBot 接口。

Item {
    id: page

    anchors.centerIn: parent
    width: 320
    height: 170

    // 宿主注入的插件显示名
    property string pluginName: ""

    signal backButtonClicked()

    // ───────── 状态 ─────────
    property var cfg: OneBot.defaults()      // 合并后的配置（config.json）
    property bool configLoaded: false
    property bool online: false
    property string statusText: "未连接"
    property var me: ({ id: "", nickname: "" })
    property string view: "sessions"          // sessions | chat | settings | help
    property string tab: "friend"             // friend | group
    property var friends: []
    property var groups: []
    property var chat: null                   // 当前会话 { type, id, name }
    property int chatGen: 0                   // 切换会话时自增，用来丢弃过期回调
    property int pollSeq: 0                   // 每次请求自增，用来丢弃超时后的迟到回调
    property bool busy: false
    property bool sending: false
    property int failStreak: 0
    property string draft: ""
    property string recallTarget: ""          // 等待确认撤回的消息 key；"" 表示没有
    property bool phrasesOpen: false
    property bool scanning: false
    property string toastMsg: ""
    property var lastMap: ({})                // 会话 key → 最后一条消息预览
    property var lastQueue: []                // 等着取预览的会话
    property int lastRev: 0
    property int pendingLast: 0
    property string settingsEndpoint: ""
    property string settingsToken: ""
    property string editTarget: ""            // 键盘正在编辑谁
    property var sysKeyboard: null            // 宿主系统键盘（YInputPage）：建一次，反复使用
    property bool sysPending: false           // 正在异步创建系统键盘
    property bool sysFailed: false            // 系统键盘不可用，退回内置键盘
    property string sysPlaceholder: ""
    property string sysPrefill: ""

    readonly property bool hasKeyBoard: typeof keyBoard !== "undefined" && keyBoard !== null
    readonly property string configUrl: Qt.resolvedUrl("config.json")

    // ───────── 配置 ─────────

    function loadConfig() {
        var xhr = new XMLHttpRequest();
        xhr.open("GET", configUrl, true);
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) return;
            var user = null;
            var warning = "";
            var text = xhr.responseText || "";
            if (text) {
                try {
                    user = JSON.parse(text);
                } catch (e) {
                    warning = "config.json 格式有误，已改用默认配置";
                }
            }
            applyConfig(user, warning);
        };
        xhr.send();
    }

    function applyConfig(user, warning) {
        if (configLoaded) return;
        configLoaded = true;
        cfg = OneBot.merge(OneBot.defaults(), user);
        OneBot.init(cfg);
        bootstrap();
        if (warning) toast(warning); // 放在 bootstrap 之后，不被它的提示盖掉
    }

    function bootstrap() {
        if (!cfg.endpoint) {
            openSettings();
            toast("先填写 OneBot 接口地址");
            return;
        }
        reconnect();
    }

    function reconnect() {
        if (busy) return;
        busy = true;
        pollSeq++;
        statusText = "连接中…";
        OneBot.loginInfo(function (r) {
            busy = false;
            watchdog.stop();
            if (!r.ok) {
                online = false;
                statusText = "未连接";
                toast(r.error);
                return;
            }
            me = { id: r.data.id, nickname: r.data.nickname };
            online = true;
            statusText = "已连接";
            failStreak = 0;
            loadSessions();
            if (view === "chat") refreshChat();
        });
        watchdog.restart();
    }

    function loadSessions() {
        OneBot.friendList(function (r) {
            if (r.ok) friends = r.data;
            else toast(r.error);
        });
        OneBot.groupList(function (r) {
            if (r.ok) groups = r.data;
            else toast(r.error);
        });
    }

    // ───────── 会话列表的最后一条消息预览 ─────────

    function sessionKey(s) {
        return s.type + ":" + s.id;
    }

    function lastTextOf(s) {
        var t = lastRev >= 0 ? lastMap[sessionKey(s)] : ""; // 读 lastRev：预览更新后绑定重新求值
        return t === undefined ? "" : t;
    }

    function ensureLast(s) {
        var k = sessionKey(s);
        if (lastMap.hasOwnProperty(k) || !online) return;
        lastMap[k] = "";
        lastRev++;
        lastQueue.push(s); // 排队取最后一条，最多同时 3 个请求
        pumpLast();
    }

    function pumpLast() {
        while (pendingLast < 3 && lastQueue.length > 0) fetchLast(lastQueue.shift());
    }

    function fetchLast(s) {
        var k = sessionKey(s);
        pendingLast++;
        OneBot.history(s, 1, me.id, function (r) {
            pendingLast--;
            var t = "";
            if (r.ok && r.data.length) {
                var m = r.data[r.data.length - 1];
                var prefix = m.self ? "我: " : (s.type === "group" && m.senderName ? m.senderName + ": " : "");
                t = prefix + m.text.replace(/\n/g, " ");
            }
            lastMap[k] = t;
            lastRev++;
            pumpLast();
        });
    }

    // ───────── 聊天 ─────────

    function openChat(s) {
        if (!s) return;
        chat = s;
        chatGen++;
        view = "chat";
        draft = "";
        recallTarget = "";
        phrasesOpen = false;
        chatModel.clear();
        refreshChat();
    }

    function closeChat() {
        chat = null;
        chatGen++;
        disarmScan();
    }

    function refreshChat() {
        if (!chat || busy) return;
        var gen = chatGen;
        var seq = ++pollSeq;
        busy = true;
        OneBot.history(chat, cfg.historyCount, me.id, function (r) {
            if (gen !== chatGen || seq !== pollSeq) return;
            busy = false;
            watchdog.stop();
            if (!r.ok) {
                onNetError(r.error);
                return;
            }
            failStreak = 0;
            if (!online) {
                online = true;
                statusText = "已连接";
            }
            applyHistory(r.data);
        });
        watchdog.restart();
    }

    function onNetError(msg) {
        failStreak++;
        if (failStreak === 1) toast(msg);
        if (failStreak >= 3) {
            online = false;
            statusText = "已断开";
            toast("连接断开，点标题栏重连");
        }
    }

    // 请求长时间没有回音（接口地址不可达）时放开轮询
    function onWatchdog() {
        if (!busy) return;
        busy = false;
        pollSeq++;
        if (!online) statusText = "未连接";
        onNetError("接口没有响应，请检查接口地址和网络");
    }

    function rowOf(m) {
        return {
            mid: m.key,
            rawId: m.id,
            text: m.text,
            name: m.senderName,
            self: m.self,
            ts: m.time,
            stamp: "",
            showTime: false,
            recalled: false
        };
    }

    function rebuild(list) {
        chatModel.clear();
        for (var i = list.length - 1; i >= 0; i--) chatModel.append(rowOf(list[i]));
        relabelTimes();
    }

    // 把新拉到的历史合并进 chatModel（模型顺序：新 → 旧）
    function applyHistory(list) {
        if (list.length === 0 && chatModel.count > 0) return; // 空结果不动现有内容
        var existing = [];
        for (var i = 0; i < chatModel.count; i++) existing.push(chatModel.get(i).mid);
        // 新结果比现有少了一半以上：多半是接口返回不稳定，整体重建而不是误标"撤回"
        if (list.length < existing.length / 2) {
            rebuild(list);
            return;
        }
        var d = OneBot.diff(existing, list);
        for (var k = 0; k < d.drop.length; k++) chatModel.remove(chatModel.count - 1);
        for (var r = 0; r < d.recall.length; r++) {
            var idx = indexOfMid(d.recall[r]);
            if (idx >= 0) chatModel.setProperty(idx, "recalled", true);
        }
        for (var p = 0; p < d.prepend.length; p++) chatModel.insert(0, rowOf(d.prepend[p]));
        relabelTimes();
    }

    function indexOfMid(key) {
        for (var i = 0; i < chatModel.count; i++) {
            if (chatModel.get(i).mid === key) return i;
        }
        return -1;
    }

    // 与上一条相隔超过 5 分钟（或是最早一条）才显示时间标签
    function relabelTimes() {
        for (var i = 0; i < chatModel.count; i++) {
            var m = chatModel.get(i);
            var older = i + 1 < chatModel.count ? chatModel.get(i + 1) : null;
            var show = older === null || m.ts - older.ts > 300;
            var label = OneBot.formatStamp(m.ts, cfg.tzOffsetMinutes);
            if (m.showTime !== show) chatModel.setProperty(i, "showTime", show);
            if (m.stamp !== label) chatModel.setProperty(i, "stamp", label);
        }
    }

    function trimmedDraft() {
        return draft.replace(/^\s+|\s+$/g, "");
    }

    function sendDraft() {
        var t = trimmedDraft();
        if (!chat || t === "" || sending) return;
        var gen = chatGen;
        sending = true;
        OneBot.send(chat, t, function (r) {
            sending = false;
            if (gen !== chatGen) return;
            if (!r.ok) {
                toast("发送失败：" + r.error);
                return;
            }
            draft = "";
            toast("已发送");
            if (!busy) refreshChat();
        });
    }

    function doRecall() {
        if (recallTarget === "" || !chat) return;
        var target = recallTarget;
        recallTarget = "";
        var idx = indexOfMid(target);
        if (idx < 0) return;
        var raw = chatModel.get(idx).rawId;
        OneBot.recall(raw, function (r) {
            toast(r.ok ? "已撤回" : "撤回失败：" + r.error);
            if (!busy) refreshChat();
        });
    }

    // ───────── 输入：扫描 / 键盘 ─────────

    function toggleScan() {
        if (scanning) {
            disarmScan();
            return;
        }
        if (!hasKeyBoard || typeof keyBoard.autoSendScan === "undefined") {
            toast("当前 PenMods 没有 keyBoard 接口，无法用扫描输入");
            return;
        }
        // 系统键盘随本页一起被销毁时，PenMods 的"输入页正打开"标记可能残留，会让扫描输入失效，这里顺手清掉
        if (typeof keyBoard.inputPageShowing !== "undefined" && keyBoard.inputPageShowing
                && (!sysKeyboard || !sysKeyboard.visible)) {
            keyBoard.inputPageShowing = false;
        }
        scanning = true;
        keyBoard.autoSendScan = true; // 拦截下一次扫描，结果从 scanFinished 信号回来
        if (!keyBoard.autoSendScan) {
            scanning = false;
            toast("系统输入页正打开，暂时不能扫描");
        }
    }

    function disarmScan() {
        if (scanning && hasKeyBoard) keyBoard.autoSendScan = false;
        scanning = false;
    }

    // 统一入口：优先用宿主的系统键盘（YInputPage，带拼音和语音），打不开再退回内置迷你键盘
    function openKeyboardForDraft() {
        editTarget = "draft";
        openInput("输入消息", draft);
    }

    function openInput(placeholder, prefill) {
        sysPlaceholder = placeholder || "";
        sysPrefill = prefill || "";
        if (sysFailed) {
            openBuiltinInput();
            return;
        }
        if (sysKeyboard) {
            showSysKeyboard();
            return;
        }
        if (sysPending) return; // 正在创建：建好后按最新的提示语和初始内容打开

        sysPending = true;
        sysWatchdog.restart();
        // 显式用异步：同步编译整条 YInputPage 依赖链会卡住点击
        var component = Qt.createComponent("qrc:/qml/YInputPage.qml", Component.Asynchronous);
        if (component.status === Component.Error) {
            sysFail(component.errorString());
            return;
        }
        var incubated = false;
        var incubate = function () {
            if (incubated) return;
            if (component.status === Component.Error) {
                sysFail(component.errorString());
                component.destroy();
                return;
            }
            if (component.status !== Component.Ready) return;
            incubated = true;
            var incubator = component.incubateObject(
                        page, { "visible": false, "destroyOnBack": false, "z": 300 }, Qt.Asynchronous);
            var ready = function () {
                if (incubator.status === Component.Error) {
                    sysFail("incubation error");
                    component.destroy();
                    return;
                }
                if (incubator.status !== Component.Ready) return;
                initSysKeyboard(incubator.object);
                component.destroy();
            };
            if (incubator.status === Component.Ready) ready();
            else incubator.onStatusChanged = ready;
        };
        if (component.status === Component.Ready) incubate();
        else component.statusChanged.connect(incubate);
    }

    // 回调只连一次；destroyOnBack 关掉，实例留着下次复用
    function initSysKeyboard(inputPage) {
        sysPending = false;
        sysWatchdog.stop();
        sysKeyboard = inputPage;
        inputPage.backButtonClicked.connect(function () {
            if (page.scanning) page.disarmScan();
        });
        inputPage.inputFinished.connect(function (input) {
            page.applyInput(input);
        });
        showSysKeyboard();
    }

    function showSysKeyboard() {
        if (!sysKeyboard) return;
        sysKeyboard.placeHolderText = sysPlaceholder;
        sysKeyboard.allowEmptyAccept = true; // 允许清空（比如把 Token 删掉）
        sysKeyboard.resetInput(sysPrefill);
        sysKeyboard.show(); // 显示后它会自己把 qmlGlobal / keyBoard 的 inputPageShowing 置真
    }

    function sysFail(reason) {
        sysPending = false;
        sysFailed = true;
        console.log("[qq] system keyboard unavailable, fallback to builtin: " + reason);
        toast("系统键盘不可用，改用内置键盘");
        openBuiltinInput();
    }

    // 内置迷你键盘（只在系统键盘打不开时用）
    function openBuiltinInput() {
        if (editTarget === "token") {
            keyboard.open("LLBot Access Token（未设置可留空）", settingsToken, true);
        } else if (editTarget === "endpoint") {
            keyboard.open("LLBot 地址（电脑IP:3000）", settingsEndpoint, false);
        } else {
            keyboard.open("输入英文 / 数字", draft, false);
        }
    }

    function applyInput(text) {
        var t = String(text || "").replace(/^\s+|\s+$/g, "");
        if (editTarget === "endpoint") settingsEndpoint = t;
        else if (editTarget === "token") settingsToken = t;
        else draft = t;
    }

    // ───────── 导航 / 设置 ─────────

    function toast(t) {
        toastMsg = t || "";
        toastTimer.restart();
    }

    function goBack() {
        if (view === "sessions") {
            backButtonClicked();
            return;
        }
        view = "sessions";
        if (chat) closeChat();
    }

    function openSettings() {
        settingsEndpoint = cfg.endpoint || "";
        settingsToken = cfg.token || "";
        view = "settings";
    }

    function editField(name) {
        editTarget = name;
        if (name === "token") openInput("LLBot Access Token（未设置可留空）", settingsToken);
        else openInput("LLBot 地址（电脑IP:3000）", settingsEndpoint);
    }

    function applySettings() {
        var next = OneBot.merge(OneBot.defaults(), cfg);
        next.endpoint = settingsEndpoint.replace(/^\s+|\s+$/g, "");
        next.token = settingsToken.replace(/^\s+|\s+$/g, "");
        cfg = OneBot.merge(OneBot.defaults(), next);
        OneBot.init(cfg);
        online = false;
        view = "sessions";
        reconnect();
    }

    function testSettings() {
        var saved = cfg;
        var trial = OneBot.merge(OneBot.defaults(), cfg);
        trial.endpoint = settingsEndpoint.replace(/^\s+|\s+$/g, "");
        trial.token = settingsToken.replace(/^\s+|\s+$/g, "");
        OneBot.init(trial);
        toast("正在测试连接…");
        OneBot.loginInfo(function (r) {
            OneBot.init(saved);
            toast(r.ok ? "连接成功：" + r.data.nickname + " (" + r.data.id + ")" : "失败：" + r.error);
        });
    }

    Component.onCompleted: loadConfig()
    Component.onDestruction: {
        disarmScan();
        // 系统键盘还开着就先让它自己收起：它会复位 inputPageShowing，否则下次扫描输入会被拦住
        if (sysKeyboard && sysKeyboard.visible) sysKeyboard.visible = false;
    }

    // ───────── 背景 ─────────
    Rectangle {
        anchors.fill: parent
        color: "#000000"
    }

    // ───────── 会话列表 ─────────
    Item {
        id: sessionsView
        anchors.fill: parent
        visible: page.view === "sessions"

        Rectangle {
            width: 320
            height: 44
            color: "#000000"

            Rectangle {
                y: 43
                width: parent.width
                height: 1
                color: "#2a2d33"
            }

            Row {
                x: 4
                y: 2
                spacing: 6

                Btn {
                    width: 52
                    height: 40
                    label: "返回"
                    onClicked: page.goBack()
                }
                Btn {
                    width: 56
                    height: 40
                    label: "好友"
                    accent: page.tab === "friend"
                    onClicked: page.tab = "friend"
                }
                Btn {
                    width: 56
                    height: 40
                    label: "群聊"
                    accent: page.tab === "group"
                    onClicked: page.tab = "group"
                }
            }

            Row {
                anchors.right: parent.right
                anchors.rightMargin: 4
                y: 2

                Btn {
                    width: 52
                    height: 40
                    label: "设置"
                    onClicked: page.openSettings()
                }
            }

            // 连接状态；点一下重新连接
            MouseArea {
                x: 186
                y: 2
                width: 72
                height: 40
                onClicked: page.reconnect()

                Text {
                    anchors.centerIn: parent
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideRight
                    text: page.online ? (page.me.nickname !== "" ? page.me.nickname : "已连接") : page.statusText
                    textFormat: Text.PlainText
                    font.pixelSize: 11
                    color: page.online ? "#4ade80" : "#f5b942"
                }
            }
        }

        ListView {
            id: sessionList
            y: 44
            width: 320
            height: 126
            clip: true
            spacing: 4
            boundsBehavior: Flickable.StopAtBounds
            model: page.tab === "friend" ? page.friends : page.groups
            delegate: sessionDelegate
        }

        Text {
            visible: sessionList.count === 0
            anchors.centerIn: sessionList
            width: 300
            horizontalAlignment: Text.AlignHCenter
            text: page.online ? (page.tab === "friend" ? "没有好友" : "没有加入群聊")
                              : "还没有连上 LLBot\n点右上角「设置」填写地址和 Token"
            textFormat: Text.PlainText
            font.pixelSize: 13
            color: "#9aa1ab"
        }
    }

    Component {
        id: sessionDelegate

        Item {
            width: sessionList.width
            height: 40

            Rectangle {
                anchors.fill: parent
                anchors.leftMargin: 3
                anchors.rightMargin: 3
                anchors.topMargin: 1
                anchors.bottomMargin: 1
                radius: 6
                border.width: 1
                border.color: ma.pressed ? "#3a4454" : "#22262c"
                color: ma.pressed ? "#262c36" : "#141619"
            }

            Column {
                anchors.left: parent.left
                anchors.leftMargin: 10
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - 24

                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    text: modelData.name
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: "#e6e8ec"
                }
                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    text: page.lastTextOf(modelData)
                    textFormat: Text.PlainText
                    font.pixelSize: 10
                    color: "#9aa1ab"
                }
            }

            MouseArea {
                id: ma
                anchors.fill: parent
                onClicked: page.openChat(modelData)
            }

            Component.onCompleted: page.ensureLast(modelData)
        }
    }

    // ───────── 聊天 ─────────
    Item {
        id: chatView
        anchors.fill: parent
        visible: page.view === "chat"

        Rectangle {
            width: 320
            height: 44
            color: "#000000"

            Rectangle {
                y: 43
                width: parent.width
                height: 1
                color: "#2a2d33"
            }

            Btn {
                x: 4
                y: 2
                width: 52
                height: 40
                label: "返回"
                onClicked: page.goBack()
            }

            // 名称 + 状态；点一下手动刷新
            MouseArea {
                x: 60
                y: 2
                width: 106
                height: 40
                onClicked: page.reconnect()

                Text {
                    y: 3
                    width: parent.width
                    elide: Text.ElideRight
                    text: page.chat ? page.chat.name : ""
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: "#e6e8ec"
                }
                Text {
                    y: 22
                    width: parent.width
                    elide: Text.ElideRight
                    text: page.scanning ? "请扫描要发送的文字…"
                         : page.online ? (page.busy ? "刷新中… · 点此刷新" : "在线 · 点此刷新")
                                       : page.statusText + " · 点此重连"
                    textFormat: Text.PlainText
                    font.pixelSize: 10
                    color: page.scanning ? "#8ecbff" : page.online ? "#9aa1ab" : "#f5b942"
                }
            }

            Row {
                x: 172
                y: 2
                spacing: 6

                Btn {
                    width: 44
                    height: 40
                    label: "扫描"
                    accent: page.scanning
                    onClicked: page.toggleScan()
                }
                Btn {
                    width: 44
                    height: 40
                    label: "键盘"
                    onClicked: page.openKeyboardForDraft()
                }
                Btn {
                    width: 44
                    height: 40
                    label: "短语"
                    accent: page.phrasesOpen
                    onClicked: page.phrasesOpen = !page.phrasesOpen
                }
            }
        }

        ListModel {
            id: chatModel
        }

        // 消息列表：从底部往上排，索引 0 是最新一条
        ListView {
            id: chatList
            y: 44
            width: 320
            height: 170 - 44 - bar.height
            clip: true
            spacing: 4
            boundsBehavior: Flickable.StopAtBounds
            verticalLayoutDirection: ListView.BottomToTop
            model: chatModel
            delegate: msgDelegate
        }

        Text {
            visible: chatList.count === 0
            anchors.centerIn: chatList
            width: 300
            horizontalAlignment: Text.AlignHCenter
            text: page.busy ? "加载中…" : (page.online ? "暂无消息" : "未连接")
            textFormat: Text.PlainText
            font.pixelSize: 13
            color: "#9aa1ab"
        }

        Component {
            id: msgDelegate

            Item {
                width: chatList.width
                height: bubble.y + bubble.height + 4

                Text {
                    id: timeText
                    visible: model.showTime
                    anchors.horizontalCenter: parent.horizontalCenter
                    anchors.top: parent.top
                    anchors.topMargin: 3
                    text: model.stamp
                    textFormat: Text.PlainText
                    font.pixelSize: 10
                    color: "#9aa1ab"
                }

                Item {
                    id: bubble
                    anchors.top: parent.top
                    anchors.topMargin: model.showTime ? timeText.height + 5 : 4
                    x: model.self ? parent.width - width - 8 : 8
                    width: model.recalled ? recalledText.width : Math.min(inner.width + 18, chatList.width - 16)
                    height: model.recalled ? recalledText.height : inner.height + 10

                    Text {
                        id: recalledText
                        visible: model.recalled
                        text: model.self ? "你撤回了一条消息" : "对方撤回了一条消息"
                        textFormat: Text.PlainText
                        font.pixelSize: 11
                        font.italic: true
                        color: "#9aa1ab"
                    }

                    Rectangle {
                        anchors.fill: parent
                        visible: !model.recalled
                        radius: 8
                        color: model.self ? "#a9d5ff" : "#1c2026"
                    }

                    Column {
                        id: inner
                        x: 9
                        y: 5
                        spacing: 1

                        Text {
                            visible: !model.self && model.name !== "" && page.chat && page.chat.type === "group"
                            text: model.name
                            textFormat: Text.PlainText
                            font.pixelSize: 10
                            color: "#8ecbff"
                        }
                        Text {
                            width: Math.min(implicitWidth, chatList.width - 34)
                            text: model.text
                            textFormat: Text.PlainText
                            wrapMode: Text.Wrap
                            maximumLineCount: 6
                            elide: Text.ElideRight
                            font.pixelSize: 12
                            color: model.self ? "#06182b" : "#e6e8ec"
                        }
                    }

                    // 长按自己发的消息 → 撤回
                    MouseArea {
                        anchors.fill: parent
                        enabled: model.self && !model.recalled
                        onPressAndHold: page.recallTarget = model.mid
                    }
                }
            }
        }

        // 底部：撤回确认 / 草稿发送
        Rectangle {
            id: bar
            anchors.bottom: parent.bottom
            width: 320
            height: visible ? 34 : 0
            visible: page.recallTarget !== "" || page.draft !== ""
            color: "#0b0c0e"

            Rectangle {
                y: 0
                width: parent.width
                height: 1
                color: "#2a2d33"
            }

            Row {
                visible: page.recallTarget !== ""
                x: 6
                y: 2
                spacing: 6

                Text {
                    height: 30
                    verticalAlignment: Text.AlignVCenter
                    text: "撤回这条消息？"
                    textFormat: Text.PlainText
                    font.pixelSize: 12
                    color: "#e6e8ec"
                }
                Btn {
                    width: 52
                    height: 30
                    fontSize: 12
                    label: "撤回"
                    accent: true
                    onClicked: page.doRecall()
                }
                Btn {
                    width: 52
                    height: 30
                    fontSize: 12
                    label: "取消"
                    onClicked: page.recallTarget = ""
                }
            }

            Row {
                visible: page.recallTarget === ""
                x: 6
                y: 2
                spacing: 6

                Text {
                    width: 196
                    height: 30
                    verticalAlignment: Text.AlignVCenter
                    elide: Text.ElideRight
                    text: "发送：" + page.draft
                    textFormat: Text.PlainText
                    font.pixelSize: 12
                    color: "#e6e8ec"
                }
                Btn {
                    width: 56
                    height: 30
                    fontSize: 12
                    label: page.sending ? "发送中" : "发送"
                    accent: true
                    enabled: !page.sending && page.trimmedDraft() !== ""
                    onClicked: page.sendDraft()
                }
                Btn {
                    width: 44
                    height: 30
                    fontSize: 12
                    label: "清除"
                    onClicked: page.draft = ""
                }
            }
        }

        // 快捷短语面板（盖在消息区上）
        Rectangle {
            id: phrasesPanel
            visible: page.phrasesOpen
            y: 44
            width: 320
            height: Math.min(170 - 44 - bar.height, phraseGrid.height + 8)
            z: 20
            color: "#0b0c0e"
            border.width: 1
            border.color: "#2a2d33"

            Flickable {
                anchors.fill: parent
                anchors.margins: 4
                clip: true
                contentWidth: width
                contentHeight: phraseGrid.height

                Grid {
                    id: phraseGrid
                    width: parent.width
                    columns: 3
                    spacing: 6

                    Repeater {
                        model: page.cfg.quick

                        Btn {
                            width: 100
                            height: 40
                            fontSize: 12
                            label: modelData
                            onClicked: {
                                page.draft = modelData;
                                page.phrasesOpen = false;
                            }
                        }
                    }
                }
            }
        }
    }

    // ───────── 设置 / 说明 ─────────
    Item {
        id: settingsView
        anchors.fill: parent
        visible: page.view === "settings" || page.view === "help"

        Rectangle {
            width: 320
            height: 44
            color: "#000000"

            Rectangle {
                y: 43
                width: parent.width
                height: 1
                color: "#2a2d33"
            }

            Btn {
                x: 4
                y: 2
                width: 52
                height: 40
                label: "返回"
                onClicked: page.goBack()
            }

            Text {
                x: 64
                y: 2
                height: 40
                verticalAlignment: Text.AlignVCenter
                text: page.view === "help" ? "使用说明" : "QQ 设置"
                textFormat: Text.PlainText
                font.pixelSize: 14
                color: "#e6e8ec"
            }
        }

        // 设置表单
        Item {
            visible: page.view === "settings"
            y: 44
            width: 320
            height: 126

            Rectangle {
                x: 4
                y: 4
                width: 312
                height: 34
                radius: 6
                color: s1.pressed ? "#262c36" : "#141619"

                Text {
                    x: 10
                    height: parent.height
                    verticalAlignment: Text.AlignVCenter
                    text: "接口地址"
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: "#e6e8ec"
                }
                Text {
                    anchors.right: parent.right
                    anchors.rightMargin: 10
                    width: 210
                    height: parent.height
                    verticalAlignment: Text.AlignVCenter
                    horizontalAlignment: Text.AlignRight
                    elide: Text.ElideLeft
                    text: page.settingsEndpoint === "" ? "未设置，点此填写" : page.settingsEndpoint
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: page.settingsEndpoint === "" ? "#f5b942" : "#8ecbff"
                }
                MouseArea {
                    id: s1
                    anchors.fill: parent
                    onClicked: page.editField("endpoint")
                }
            }

            Rectangle {
                x: 4
                y: 42
                width: 312
                height: 34
                radius: 6
                color: s2.pressed ? "#262c36" : "#141619"

                Text {
                    x: 10
                    height: parent.height
                    verticalAlignment: Text.AlignVCenter
                    text: "Access Token"
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: "#e6e8ec"
                }
                Text {
                    anchors.right: parent.right
                    anchors.rightMargin: 10
                    width: 210
                    height: parent.height
                    verticalAlignment: Text.AlignVCenter
                    horizontalAlignment: Text.AlignRight
                    elide: Text.ElideLeft
                    text: page.settingsToken === "" ? "未设置，点此填写" : "已设置，点此修改"
                    textFormat: Text.PlainText
                    font.pixelSize: 13
                    color: page.settingsToken === "" ? "#f5b942" : "#8ecbff"
                }
                MouseArea {
                    id: s2
                    anchors.fill: parent
                    onClicked: page.editField("token")
                }
            }

            Row {
                x: 4
                y: 80
                spacing: 6

                Btn {
                    width: 84
                    height: 32
                    label: "测试连接"
                    onClicked: page.testSettings()
                }
                Btn {
                    width: 68
                    height: 32
                    label: "保存并连接"
                    fontSize: 11
                    accent: true
                    onClicked: page.applySettings()
                }
                Btn {
                    width: 52
                    height: 32
                    label: "说明"
                    onClicked: page.view = "help"
                }
            }

            Text {
                x: 8
                y: 112
                width: 304
                elide: Text.ElideRight
                text: "此处修改仅本次有效；永久生效请编辑插件目录下的 config.json"
                textFormat: Text.PlainText
                font.pixelSize: 10
                color: "#9aa1ab"
            }
        }

        // 使用说明
        Flickable {
            visible: page.view === "help"
            y: 44
            width: 320
            height: 126
            clip: true
            contentWidth: width
            contentHeight: helpText.height + 12

            Text {
                id: helpText
                x: 8
                y: 6
                width: 304
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                font.pixelSize: 11
                lineHeight: 1.25
                color: "#e6e8ec"
                text: "本插件是词典笔上的 QQ 客户端，收发都通过 OneBot v11 HTTP 接口完成，电脑上的 LLBot 与 QQ 必须保持在线。\n\n"
                      + "1. 电脑运行 LLBot（LuckyLilliaBot），在「插件」页安装并启用 NTQQ 协议、OneBot 11，登录 QQ。\n"
                      + "2. 进入「OneBot 11」→「添加适配器」→「HTTP 服务」：监听地址填 0.0.0.0，端口 3000，设置 Token 并启用。\n"
                      + "3. 让词典笔和电脑连同一个局域网，电脑防火墙放行 TCP 3000 端口。\n"
                      + "4. 回到「QQ 设置」填写地址（电脑 IP:3000）和相同的 Token，点「测试连接」。\n"
                      + "5. 想永久保存，就把这两项写进插件目录里的 config.json；完整指南见 plugins/qq/README.md。\n\n"
                      + "输入方式：「键盘」打开系统键盘，可以拼音输入；「扫描」把纸面上的文字加进草稿；「短语」发预设回复。\n"
                      + "长按自己发的消息可以撤回。\n\n"
                      + "注意：LLBot 等协议端属于第三方工具，账号有被腾讯风控的可能。"
            }
        }
    }

    // ───────── 叠加层：键盘 / 提示 ─────────

    Keyboard {
        id: keyboard

        onAccepted: page.applyInput(text)
    }

    Rectangle {
        visible: page.toastMsg !== ""
        z: 200
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.bottom: parent.bottom
        anchors.bottomMargin: 40
        width: toastText.width + 20
        height: toastText.height + 10
        radius: 8
        color: "#f2d6ebff"

        Text {
            id: toastText
            x: 10
            y: 5
            width: Math.min(implicitWidth, 280)
            wrapMode: Text.Wrap
            horizontalAlignment: Text.AlignHCenter
            text: page.toastMsg
            textFormat: Text.PlainText
            font.pixelSize: 12
            color: "#06182b"
        }
    }

    // ───────── 计时器 / 宿主信号 ─────────

    Timer {
        id: toastTimer
        interval: 2400
        onTriggered: page.toastMsg = ""
    }

    // 聊天页轮询：拉最近的历史，增量合并进列表
    Timer {
        interval: page.cfg.pollInterval * 1000
        running: page.view === "chat" && page.online
        repeat: true
        triggeredOnStart: true
        onTriggered: page.refreshChat()
    }

    // 请求超过 12 秒没有回音：视为失败，放开轮询
    Timer {
        id: watchdog
        interval: 12000
        onTriggered: page.onWatchdog()
    }

    // 系统键盘 4 秒还没建出来：按不可用处理，退回内置键盘
    Timer {
        id: sysWatchdog
        interval: 4000
        onTriggered: {
            if (page.sysPending) page.sysFail("timeout");
        }
    }

    // 配置文件读不出来时的兜底：超时按默认配置启动
    Timer {
        interval: 1500
        running: !page.configLoaded
        onTriggered: page.applyConfig(null)
    }

    // PenMods 的扫描结果：只有本页主动开启扫描输入时才处理
    Connections {
        target: page.hasKeyBoard ? keyBoard : null
        ignoreUnknownSignals: true
        onScanFinished: {
            if (!page.scanning) return;
            page.disarmScan();
            var t = String(arguments[0]).replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
            if (t !== "") page.draft = (page.draft !== "" ? page.draft + " " : "") + t;
            page.toast("已加入草稿，点「发送」发出");
        }
    }
}
