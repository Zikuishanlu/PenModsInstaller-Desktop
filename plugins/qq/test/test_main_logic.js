// Main.qml 页面逻辑测试（本机没有 Qt，不能真正加载 QML）：
// 把根对象里的 function 原样抽出来，放进一个模拟了页面属性 / ListModel / 计时器的环境里跑。
//   node test/test_main_logic.js
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const pluginDir = path.join(__dirname, "..", "com.penmodsplugin.qq");
const plain = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));

// ── 假的 XMLHttpRequest：默认同步应答；auto=false 时挂起，由测试手动应答 ──
function makeXHRClass(state) {
    return class FakeXHR {
        constructor() {
            this.readyState = 0;
            this.status = 0;
            this.responseText = "";
            this.headers = {};
        }
        open(method, url) {
            this.method = method;
            this.url = url;
        }
        setRequestHeader(k, v) {
            this.headers[k] = v;
        }
        send(body) {
            this.body = body;
            state.requests.push(this);
            if (state.auto) this.respond();
        }
        respond() {
            this.done = true;
            const res = state.responder(this);
            this.status = res.status;
            this.responseText = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
            this.readyState = 4;
            this.onreadystatechange();
        }
    };
}

// ── OneBot.js（独立上下文，页面里通过 OneBot.xxx 调用）──
const obState = { requests: [], auto: true, responder: () => ({ status: 200, body: "" }) };
const obSrc = fs.readFileSync(path.join(pluginDir, "OneBot.js"), "utf8").replace(/^\.pragma library[^\n]*\n/, "");
const obCtx = { XMLHttpRequest: makeXHRClass(obState) };
vm.createContext(obCtx);
vm.runInContext(obSrc, obCtx, { filename: "OneBot.js" });
const OneBot = obCtx;
const ok = (data) => ({ status: 200, body: { status: "ok", retcode: 0, data } });

// ── 页面环境 ──
const mainSrc = fs.readFileSync(path.join(pluginDir, "Main.qml"), "utf8");

// 根对象的属性声明：用来保证下面的初始值表没有漏项
const declared = [...mainSrc.matchAll(/^    (?:readonly )?property \w+ (\w+)/gm)].map((m) => m[1]);
const initial = {
    pluginName: "",
    cfg: OneBot.defaults(),
    configLoaded: false,
    online: false,
    statusText: "未连接",
    me: { id: "", nickname: "" },
    view: "sessions",
    tab: "friend",
    friends: [],
    groups: [],
    chat: null,
    chatGen: 0,
    pollSeq: 0,
    busy: false,
    sending: false,
    failStreak: 0,
    draft: "",
    recallTarget: "",
    phrasesOpen: false,
    scanning: false,
    toastMsg: "",
    lastMap: {},
    lastQueue: [],
    lastRev: 0,
    pendingLast: 0,
    settingsEndpoint: "",
    settingsToken: "",
    editTarget: "",
    sysKeyboard: null,
    sysPending: false,
    sysFailed: false,
    sysPlaceholder: "",
    sysPrefill: "",
    hasKeyBoard: false,
    configUrl: "file:///userdisk/PenMods/plugins/com.penmodsplugin.qq/config.json"
};
assert.deepStrictEqual(declared.sort(), Object.keys(initial).sort(), "initial 表与 Main.qml 的属性声明不一致");

// 假 ListModel：只要页面用到的 count / get / append / insert / remove / setProperty / clear
function makeListModel() {
    const rows = [];
    return {
        rows,
        get count() { return rows.length; },
        clear() { rows.length = 0; },
        append(o) { rows.push(Object.assign({}, o)); },
        insert(i, o) { rows.splice(i, 0, Object.assign({}, o)); },
        remove(i) { rows.splice(i, 1); },
        setProperty(i, k, v) { rows[i][k] = v; },
        get(i) { return rows[i]; }
    };
}

const pageState = { requests: [], auto: true, responder: () => ({ status: 0, body: "" }) };
const timers = { toast: 0, watchdogRestarts: 0, watchdogStops: 0, sysRestarts: 0, sysStops: 0 };
const kbOpens = [];
const sysCalls = []; // 传给 Qt.createComponent 的参数

// 假的宿主系统键盘（YInputPage 实例）
function fakeInputPage() {
    const fake = {
        visible: false, shown: 0, reset: undefined, props: null,
        placeHolderText: "", allowEmptyAccept: false,
        backButtonClicked: { connect(fn) { fake.back = fn; } },
        inputFinished: { connect(fn) { fake.finish = fn; } },
        show() { fake.shown++; fake.visible = true; },
        resetInput(t) { fake.reset = t; }
    };
    return fake;
}

// 假的 Qt.createComponent：factory() 返回一个组件对象
//   ready   → 组件立刻可用，孵化也立刻完成
//   loading → 组件和孵化都要测试手动推进
//   error   → 组件直接报错
function componentFactory(kind, state) {
    return () => {
        state.created++;
        const component = {
            status: kind === "error" ? 0 : kind === "loading" ? 1 : 2,
            errorString() { return "qml not found"; },
            destroy() { state.destroyed++; },
            statusChanged: { connect(fn) { state.componentCb = fn; } },
            incubateObject(parent, props, mode) {
                state.incubatedWith = { parent, props, mode };
                if (kind !== "loading") return { status: 2, object: fakeInputPage() };
                const incubator = { status: 1, object: null };
                incubator.onStatusChanged = null;
                state.incubator = incubator;
                return incubator;
            }
        };
        state.component = component;
        return component;
    };
}

function freshPage(sysFactory) {
    const ctx = Object.assign({ OneBot }, JSON.parse(JSON.stringify(initial)), {
        XMLHttpRequest: makeXHRClass(pageState),
        chatModel: makeListModel(),
        toastTimer: { restart() { timers.toast++; } },
        watchdog: { restart() { timers.watchdogRestarts++; }, stop() { timers.watchdogStops++; } },
        sysWatchdog: { restart() { timers.sysRestarts++; }, stop() { timers.sysStops++; } },
        keyboard: { open(...args) { kbOpens.push(args); } },
        Component: { Error: 0, Loading: 1, Ready: 2, Asynchronous: 1 },
        Qt: { Asynchronous: 1, createComponent(url, mode) { sysCalls.push([url, mode]); return (sysFactory || (() => ({ status: 0, errorString: () => "no qt", destroy() {} })))(); } },
        backButtonClicked() { ctx.closed = (ctx.closed || 0) + 1; }
    });
    vm.createContext(ctx);
    const functions = [...mainSrc.matchAll(/^    function (\w+)\(([^)]*)\) \{\r?\n([\s\S]*?)^    \}/gm)];
    assert.ok(functions.length >= 30, "抽取到的函数数量不对: " + functions.length);
    vm.runInContext(functions.map((m) => "function " + m[1] + "(" + m[2] + ") {\n" + m[3] + "\n}").join("\n"), ctx, { filename: "Main.qml.functions" });
    Object.defineProperty(ctx, "page", { value: ctx, enumerable: false }); // QML 根对象的 id
    return ctx;
}

let passed = 0;
function test(name, fn) {
    obState.requests = []; pageState.requests = []; obState.auto = true; pageState.auto = true; kbOpens.length = 0; sysCalls.length = 0;
    for (const k of Object.keys(timers)) timers[k] = 0;
    fn();
    passed++;
    console.log("  ok  " + name);
}
const configJson = fs.readFileSync(path.join(pluginDir, "config.json"), "utf8");

console.log("Main.qml 页面逻辑");

test("config.json 读不到 / 没填接口 → 进入设置页", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 0, body: "" });
    page.loadConfig();
    assert.strictEqual(page.configLoaded, true);
    assert.strictEqual(page.view, "settings");
    assert.ok(/先填写/.test(page.toastMsg));

    const p2 = freshPage();
    pageState.responder = () => ({ status: 200, body: configJson });
    p2.loadConfig();
    assert.strictEqual(p2.view, "settings");
    assert.strictEqual(p2.settingsEndpoint, "");
    assert.strictEqual(p2.cfg.quick.length, 6);
    assert.strictEqual(obState.requests.length, 0, "没填接口地址不应发请求");
});

test("config.json 格式错误 → 用默认配置并提示", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 200, body: "{ endpoint: " });
    page.loadConfig();
    assert.ok(/格式有误/.test(page.toastMsg));
    assert.strictEqual(page.cfg.pollInterval, 5);
});

test("连接：登录信息 + 好友 / 群列表", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 200, body: JSON.stringify({ endpoint: "10.0.0.2:3000", token: "t" }) });
    obState.responder = (req) => {
        if (/get_login_info$/.test(req.url)) return ok({ user_id: 10001, nickname: "阿笔" });
        if (/get_friend_list$/.test(req.url)) return ok([{ user_id: 2, nickname: "乙" }, { user_id: 3, nickname: "丙" }]);
        if (/get_group_list$/.test(req.url)) return ok([{ group_id: 9, group_name: "班群", member_count: 3 }]);
        throw new Error("意外请求 " + req.url);
    };
    page.loadConfig();
    assert.strictEqual(page.online, true);
    assert.strictEqual(page.statusText, "已连接");
    assert.strictEqual(page.me.id, "10001");
    assert.strictEqual(page.friends.length, 2);
    assert.strictEqual(page.groups.length, 1);
    assert.strictEqual(page.busy, false);
    assert.strictEqual(page.view, "sessions");
    const login = obState.requests.find((r) => /get_login_info$/.test(r.url));
    assert.strictEqual(login.url, "http://10.0.0.2:3000/get_login_info");
    assert.strictEqual(login.headers.Authorization, "Bearer t");
});

test("连接失败 → 未连接 + 提示原因", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 200, body: '{"endpoint":"10.0.0.2:3000"}' });
    obState.responder = () => ({ status: 401, body: { status: "failed", retcode: 1403, message: "token验证失败" } });
    page.loadConfig();
    assert.strictEqual(page.online, false);
    assert.strictEqual(page.statusText, "未连接");
    assert.ok(/token验证失败/.test(page.toastMsg));
    assert.strictEqual(page.busy, false);
});

test("LLBot 403 token verify failed → 提示检查 LLBot Token", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 200, body: '{"endpoint":"http://10.0.0.2:3000","token":"wrong"}' });
    // LLBot 鉴权失败时返回 HTTP 403 + {message:"token verify failed"}，没有 status/retcode 字段
    obState.responder = () => ({ status: 403, body: { message: "token verify failed" } });
    page.loadConfig();
    assert.strictEqual(page.online, false);
    assert.strictEqual(page.statusText, "未连接");
    assert.ok(/Access Token/.test(page.toastMsg) && /LLBot/.test(page.toastMsg), page.toastMsg);
    assert.strictEqual(page.busy, false);
});

const historyOf = (ids) => ({ status: 200, body: { status: "ok", retcode: 0, data: { messages: ids.map((id, i) => ({
    message_id: id, time: Math.floor(Date.now() / 1000) - 600 + i * 10, sender_id: id % 2 ? 10001 : 2,
    sender: { user_id: id % 2 ? 10001 : 2, nickname: id % 2 ? "阿笔" : "乙" }, message: "消息" + id
})) } } });

function connectedPage() {
    const page = freshPage();
    page.cfg = OneBot.merge(OneBot.defaults(), { endpoint: "10.0.0.2:3000" });
    OneBot.init(page.cfg);
    page.me = { id: "10001", nickname: "阿笔" };
    page.online = true;
    return page;
}

test("打开会话：首次加载，最新在上（索引 0），只有最早一条显示时间", () => {
    const page = connectedPage();
    obState.responder = () => historyOf([1, 2, 3]);
    page.openChat({ type: "friend", id: "2", name: "乙" });
    assert.strictEqual(page.view, "chat");
    assert.strictEqual(page.chatModel.count, 3);
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["3", "2", "1"]);
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.self)), [true, false, true]);
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.showTime)), [false, false, true]);
    assert.ok(/^\d\d:\d\d$/.test(page.chatModel.rows[2].stamp));
    assert.strictEqual(page.chatModel.rows[0].rawId, 3, "原始 id 类型保留");
    assert.strictEqual(page.busy, false);
});

test("轮询：新消息插到最前，旧的不动", () => {
    const page = connectedPage();
    obState.responder = () => historyOf([1, 2, 3]);
    page.openChat({ type: "friend", id: "2", name: "乙" });
    const oldRow = page.chatModel.rows[2];
    obState.responder = () => historyOf([1, 2, 3, 4, 5]);
    page.refreshChat();
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["5", "4", "3", "2", "1"]);
    assert.strictEqual(page.chatModel.rows[4], oldRow, "已有行对象未被重建");
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.showTime)), [false, false, false, false, true]);
});

test("轮询：窗口滑动从最旧端移除；中途消失的标记为撤回", () => {
    const page = connectedPage();
    obState.responder = () => historyOf([1, 2, 3, 4]);
    page.openChat({ type: "friend", id: "2", name: "乙" });
    // 1 滑出窗口
    obState.responder = () => historyOf([2, 3, 4, 5]);
    page.refreshChat();
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["5", "4", "3", "2"]);
    assert.strictEqual(page.chatModel.rows.some((r) => r.recalled), false, "滑出的不算撤回");
    // 3 被撤回（从历史里消失）：行保留并标记，不移除
    obState.responder = () => historyOf([2, 4, 5]);
    page.refreshChat();
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["5", "4", "3", "2"]);
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.recalled)), [false, false, true, false]);
    // 再轮询一次：仍保持已撤回状态，不重复插进来
    page.refreshChat();
    assert.strictEqual(page.chatModel.count, 4);
    assert.strictEqual(page.chatModel.rows[2].recalled, true);
    // 被撤回的成了最旧一条后随窗口滑出
    obState.responder = () => historyOf([4, 5, 6]);
    page.refreshChat();
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["6", "5", "4"]);
});

test("轮询：结果骤减 → 整体重建；空结果 → 不动现有内容", () => {
    const page = connectedPage();
    obState.responder = () => historyOf([1, 2, 3, 4, 5, 6]);
    page.openChat({ type: "friend", id: "2", name: "乙" });
    obState.responder = () => historyOf([5, 6]);
    page.refreshChat();
    assert.deepStrictEqual(plain(page.chatModel.rows.map((r) => r.mid)), ["6", "5"]);
    assert.strictEqual(page.chatModel.rows.some((r) => r.recalled), false, "重建时不应误标撤回");
    obState.responder = () => historyOf([]);
    page.refreshChat();
    assert.strictEqual(page.chatModel.count, 2);
});

test("发送：成功清空草稿并刷新；失败保留草稿并提示", () => {
    const page = connectedPage();
    obState.responder = () => historyOf([1]);
    page.openChat({ type: "group", id: "9", name: "班群" });
    page.draft = "  大家好  ";
    obState.responder = (req) => {
        if (/history$/.test(req.url)) return historyOf([1, 77]); // 发送成功后会刷新历史
        assert.ok(/send_group_msg$/.test(req.url), req.url);
        assert.deepStrictEqual(JSON.parse(req.body), { message: "大家好", auto_escape: true, group_id: 9 });
        return ok({ message_id: 77 });
    };
    page.sendDraft();
    assert.strictEqual(page.draft, "");
    assert.strictEqual(page.sending, false);
    assert.ok(/已发送/.test(page.toastMsg));

    page.draft = "再发一条";
    obState.responder = () => ({ status: 200, body: { status: "failed", retcode: 1200, message: "被风控" } });
    page.sendDraft();
    assert.strictEqual(page.draft, "再发一条");
    assert.ok(/发送失败/.test(page.toastMsg) && /被风控/.test(page.toastMsg));

    page.draft = "   ";
    obState.requests = [];
    page.sendDraft();
    assert.strictEqual(obState.requests.length, 0, "空白草稿不发送");
});

test("撤回：把原始 message_id 原样传回", () => {
    const page = connectedPage();
    obState.responder = () => ({ status: 200, body: { status: "ok", retcode: 0, data: { messages: [
        { message_id: "-2099120600", time: 1000, sender_id: 10001, sender: { user_id: 10001, nickname: "阿笔" }, message: "发错了" }
    ] } } });
    page.openChat({ type: "friend", id: "2", name: "乙" });
    page.recallTarget = "-2099120600";
    obState.responder = (req) => {
        if (/history$/.test(req.url)) return historyOf([1]); // 撤回后会刷新历史
        assert.ok(/delete_msg$/.test(req.url), req.url);
        assert.deepStrictEqual(JSON.parse(req.body), { message_id: "-2099120600" });
        return ok(null);
    };
    page.doRecall();
    assert.strictEqual(page.recallTarget, "");
    assert.ok(/已撤回/.test(page.toastMsg));
});

test("网络错误：连续 3 次后下线；看门狗放开忙标志", () => {
    const page = connectedPage();
    page.chat = { type: "friend", id: "2", name: "乙" };
    obState.auto = false;
    for (let i = 0; i < 3; i++) {
        obState.responder = () => ({ status: 0, body: "" });
        obState.auto = true;
        page.refreshChat();
    }
    assert.strictEqual(page.online, false);
    assert.strictEqual(page.statusText, "已断开");
    assert.ok(/连接断开/.test(page.toastMsg));

    const p2 = connectedPage();
    p2.chat = { type: "friend", id: "2", name: "乙" };
    obState.auto = false;
    p2.refreshChat();
    assert.strictEqual(p2.busy, true);
    p2.onWatchdog();
    assert.strictEqual(p2.busy, false);
    // 迟到的应答要被丢弃
    assert.strictEqual(obState.requests.length, 4, "前 3 次失败 + 这次挂起的 1 次");
    obState.requests[3].respond();
    assert.strictEqual(p2.chatModel.count, 0, "看门狗触发后才到的应答被丢弃");
    obState.auto = true;
});

test("会话列表预览：排队、最多 3 个并发、自己的消息加「我:」", () => {
    const page = connectedPage();
    obState.auto = false;
    const sessions = [1, 2, 3, 4, 5].map((n) => ({ type: "friend", id: String(n), name: "人" + n }));
    sessions.forEach((s) => page.ensureLast(s));
    assert.strictEqual(obState.requests.length, 3, "同时只发 3 个");
    assert.strictEqual(page.lastTextOf(sessions[0]), "");
    assert.strictEqual(page.pendingLast, 3);
    obState.responder = (req) => {
        const uid = JSON.parse(req.body).user_id;
        const mine = uid % 2 === 1;
        return ok({ messages: [
            { message_id: uid, time: 1, sender_id: mine ? 10001 : 2,
              sender: { user_id: mine ? 10001 : 2, nickname: "乙" }, message: "预览\n换行 " + uid }
        ] });
    };
    // 按先后顺序应答（先发的先回），直到队列清空
    let next;
    while ((next = obState.requests.find((r) => !r.done))) next.respond();
    assert.strictEqual(obState.requests.length, 5, "队列里的都发出去");
    assert.strictEqual(obState.requests.length, 5, "队列里的都发出去");
    assert.strictEqual(page.pendingLast, 0);
    assert.strictEqual(page.lastTextOf(sessions[0]), "我: 预览 换行 1");
    assert.strictEqual(page.lastTextOf(sessions[1]), "预览 换行 2");
    page.ensureLast(sessions[0]);
    assert.strictEqual(obState.requests.length, 5, "已有预览的会话不重复请求");
});

test("导航：返回逐级退出，最外层发 backButtonClicked", () => {
    const page = connectedPage();
    page.view = "help";
    page.goBack();
    assert.strictEqual(page.view, "sessions");
    page.goBack();
    assert.strictEqual(page.closed, 1);
    page.view = "chat";
    page.chat = { type: "friend", id: "2" };
    page.scanning = false;
    page.goBack();
    assert.strictEqual(page.view, "sessions");
    assert.strictEqual(page.chat, null);
});

test("设置页：临时改接口地址后重连", () => {
    const page = freshPage();
    pageState.responder = () => ({ status: 200, body: configJson });
    page.loadConfig();
    assert.strictEqual(page.view, "settings");
    page.settingsEndpoint = " 10.0.0.9:3001 ";
    page.settingsToken = " tok ";
    obState.responder = (req) => (/get_login_info$/.test(req.url) ? ok({ user_id: 1, nickname: "n" }) : ok([]));
    page.applySettings();
    assert.strictEqual(page.cfg.endpoint, "10.0.0.9:3001");
    assert.strictEqual(page.cfg.token, "tok");
    assert.strictEqual(page.view, "sessions");
    assert.strictEqual(page.online, true);
    assert.strictEqual(page.configUrl.indexOf("https://"), -1, "配置只从本地文件读");
});

test("没有 keyBoard 接口时，扫描按钮只提示；导航与键盘不崩", () => {
    const page = connectedPage();
    page.view = "chat";
    page.toggleScan();
    assert.strictEqual(page.scanning, false);
    assert.ok(/keyBoard/.test(page.toastMsg));
    page.openKeyboardForDraft();
    assert.deepStrictEqual(kbOpens[0][2], false);
    page.editField("token");
    assert.deepStrictEqual(kbOpens[1][2], true, "Token 用掩码输入");
});

test("系统键盘：异步建出来后显示，结果写回草稿，实例复用", () => {
    const st = { created: 0, destroyed: 0 };
    const page = freshPage(componentFactory("loading", st));
    page.view = "chat";
    page.draft = "旧草稿";
    page.openKeyboardForDraft();
    assert.strictEqual(st.created, 1, "只建一次组件");
    assert.strictEqual(page.sysPending, true);
    assert.deepStrictEqual(sysCalls.map((c) => c[0]), ["qrc:/qml/YInputPage.qml"], "加载宿主的系统键盘页，且用异步方式");
    assert.strictEqual(kbOpens.length, 0, "系统键盘还在创建，不该弹内置键盘");
    page.openKeyboardForDraft(); // 创建中再点一次：不重复建
    assert.strictEqual(st.created, 1);
    assert.strictEqual(timers.sysRestarts, 1, "启动了创建看门狗");

    // 组件编译完成 → 开始孵化
    st.component.status = 2; // Component.Ready
    st.componentCb();
    assert.ok(st.incubatedWith, "开始孵化");
    // vm 里的全局对象和外面的 ctx 不是同一个引用，只认它带着本页的方法
    assert.ok(st.incubatedWith.parent && typeof st.incubatedWith.parent.applyInput === "function", "挂在插件页根对象下");
    assert.strictEqual(st.incubatedWith.props["destroyOnBack"], false, "返回时不自毁，留给下次复用");
    assert.strictEqual(st.incubatedWith.props.visible, false, "先隐藏创建，再 show()");
    assert.strictEqual(st.incubatedWith.props.z, 300, "盖在本页所有内容之上");
    assert.strictEqual(page.sysKeyboard, null, "孵化未完成");
    // 第二次组件状态变化不会重复孵化
    st.componentCb();
    assert.ok(st.incubatedWith.parent && typeof st.incubatedWith.parent.applyInput === "function");
    // 孵化完成 → 初始化并显示
    const fake = fakeInputPage();
    st.incubator.status = 2; st.incubator.object = fake;
    st.incubator.onStatusChanged();
    assert.strictEqual(page.sysKeyboard, fake);
    assert.strictEqual(page.sysPending, false);
    assert.strictEqual(timers.sysStops, 1, "看门狗停掉");
    assert.strictEqual(st.destroyed, 1, "组件用完即销");
    assert.strictEqual(fake.shown, 1);
    assert.strictEqual(fake.visible, true);
    assert.strictEqual(fake.reset, "旧草稿", "预填原有草稿");
    assert.strictEqual(fake.placeHolderText, "输入消息");
    assert.strictEqual(fake.allowEmptyAccept, true, "允许清空");
    assert.strictEqual(kbOpens.length, 0);

    // 点确认：内容回到草稿；再点返回不崩
    fake.finish("  你好，世界 ");
    assert.strictEqual(page.draft, "你好，世界");
    fake.back();
    fake.visible = false;
    // 再开：复用实例，带最新草稿
    page.openKeyboardForDraft();
    assert.strictEqual(st.created, 1, "复用，不再创建");
    assert.strictEqual(fake.shown, 2);
    assert.strictEqual(fake.reset, "你好，世界");
});

test("系统键盘：同步可用时直接显示；设置页两个输入框共用", () => {
    const st = { created: 0, destroyed: 0 };
    const page = freshPage(componentFactory("ready", st));
    page.editField("endpoint");
    const fake = page.sysKeyboard;
    assert.ok(fake, "立刻可用");
    assert.strictEqual(fake.placeHolderText, "LLBot 地址（电脑IP:3000）");
    assert.strictEqual(st.destroyed, 1);
    fake.finish("10.0.0.9:3000");
    assert.strictEqual(page.settingsEndpoint, "10.0.0.9:3000");
    page.editField("token");
    assert.strictEqual(page.sysKeyboard, fake, "和接口地址输入共用同一个实例");
    assert.ok(/Token/.test(fake.placeHolderText));
    fake.finish("tok");
    assert.strictEqual(page.settingsToken, "tok");
    page.editField("token");
    assert.strictEqual(fake.reset, "tok", "预填已有 Token");
    fake.finish("");
    assert.strictEqual(page.settingsToken, "", "可以清空");
});

test("系统键盘：组件报错 / 孵化报错 / 超时 → 退回内置键盘", () => {
    let page = freshPage(componentFactory("error", { created: 0, destroyed: 0 }));
    page.openKeyboardForDraft();
    assert.strictEqual(page.sysFailed, true);
    assert.ok(/系统键盘不可用/.test(page.toastMsg));
    assert.strictEqual(kbOpens.length, 1, "退回内置键盘");
    page.editField("endpoint");
    assert.strictEqual(kbOpens.length, 2, "之后直接用内置键盘，不再尝试");
    assert.deepStrictEqual(kbOpens[1][2], false);
    page.editField("token");
    assert.deepStrictEqual(kbOpens[2][2], true, "内置键盘里 Token 仍是掩码");

    const st = { created: 0, destroyed: 0 };
    page = freshPage(componentFactory("loading", st));
    page.openKeyboardForDraft();
    st.component.status = 2;
    st.componentCb();
    st.incubator.status = 0; // Component.Error
    st.incubator.onStatusChanged();
    assert.strictEqual(page.sysFailed, true);
    assert.strictEqual(st.destroyed, 1);

    const st2 = { created: 0, destroyed: 0 };
    page = freshPage(componentFactory("loading", st2));
    page.openKeyboardForDraft();
    assert.strictEqual(page.sysPending, true);
    if (page.sysPending) page.sysFail("timeout"); // 看门狗触发的内容
    assert.strictEqual(page.sysPending, false);
    assert.strictEqual(kbOpens.length, 5, "超时后退回内置键盘（前面已有 4 次）");
});

test("扫描输入：输入页标记残留时自动清掉", () => {
    const page = connectedPage();
    const kb = { autoSendScan: false, inputPageShowing: true }; // 上次页面被销毁时留下的残留
    Object.defineProperty(page, "keyBoard", { value: kb, configurable: true, writable: true });
    page.hasKeyBoard = true;
    page.toggleScan();
    assert.strictEqual(kb.inputPageShowing, false, "残留标记被清掉");
    assert.strictEqual(kb.autoSendScan, true);
    assert.strictEqual(page.scanning, true);
    page.disarmScan();
    assert.strictEqual(kb.autoSendScan, false);
});

console.log("\n" + passed + " 项通过");
