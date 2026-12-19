// OneBot.js 的逻辑测试（不依赖 QML）：node test/test_onebot.js
// 用一个假的 XMLHttpRequest 记录请求、按需返回应答。
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

let requests = [];     // 已发出的请求
let responder = null;  // function(req) → { status, body }

class FakeXHR {
    constructor() {
        this.readyState = 0;
        this.status = 0;
        this.responseText = "";
        this.headers = {};
    }
    open(method, url) {
        this.method = method;
        this.url = url;
        this.readyState = 1;
    }
    setRequestHeader(k, v) {
        this.headers[k] = v;
    }
    send(body) {
        this.body = body;
        requests.push(this);
        const res = responder(this) || { status: 200, body: { status: "failed", retcode: 1404, message: "no responder" } };
        this.status = res.status;
        this.responseText = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
        this.readyState = 4;
        this.onreadystatechange();
    }
}

const source = fs.readFileSync(path.join(__dirname, "..", "com.penmodsplugin.qq", "OneBot.js"), "utf8")
    .replace(/^\.pragma library[^\n]*\n/, "");
const ctx = { XMLHttpRequest: FakeXHR };
vm.createContext(ctx);
vm.runInContext(source, ctx, { filename: "OneBot.js" });
const OneBot = ctx;
OneBot.init({ endpoint: "192.168.1.10:3000/", token: "abc" });

// 被测代码跑在另一个 vm 上下文里，对象原型不同，比较前先过一遍 JSON
const plain = (v) => JSON.parse(JSON.stringify(v));
const eq = (actual, expected) => assert.deepStrictEqual(plain(actual), plain(expected));

// 每个用例从同一份配置、空的请求记录开始
function reset() {
    requests = [];
    OneBot.init({ endpoint: "192.168.1.10:3000/", token: "abc" });
}
let passed = 0;
function test(name, fn) {
    reset();
    fn();
    passed++;
    console.log("  ok  " + name);
}
const last = () => requests[requests.length - 1];
const ok = (data) => ({ status: 200, body: { status: "ok", retcode: 0, data } });
const bodyOf = (req) => JSON.parse(req.body);

console.log("OneBot.js");

test("端点归一化 + 鉴权头", () => {
    responder = () => ok({ user_id: 10001, nickname: "小明" });
    OneBot.loginInfo((r) => eq(r.data, { id: "10001", nickname: "小明" }));
    assert.strictEqual(last().url, "http://192.168.1.10:3000/get_login_info");
    assert.strictEqual(last().headers.Authorization, "Bearer abc");
    assert.strictEqual(OneBot.normalizeEndpoint("a.b:1/x/"), "http://a.b:1/x");
    assert.strictEqual(OneBot.normalizeEndpoint("  "), "");
    // 从 LLBot WebUI / 浏览器复制来的地址：去掉 query、/_events、动作后缀与末尾斜杠
    assert.strictEqual(OneBot.normalizeEndpoint("http://192.168.1.10:3000/?access_token=abc"), "http://192.168.1.10:3000");
    assert.strictEqual(OneBot.normalizeEndpoint("192.168.1.10:3000/_events"), "http://192.168.1.10:3000");
    assert.strictEqual(OneBot.normalizeEndpoint("http://192.168.1.10:3000/get_login_info/"), "http://192.168.1.10:3000");
    assert.strictEqual(OneBot.normalizeEndpoint("http://192.168.1.10:3000/send_group_msg?x=1"), "http://192.168.1.10:3000");
    assert.strictEqual(OneBot.merge(OneBot.defaults(), { endpoint: " 10.0.0.2:3000 ", token: " tok " }).token, "tok");
});

test("LLBot 403 token verify failed → 明确的 Token 提示", () => {
    responder = () => ({ status: 403, body: { message: "token verify failed" } });
    OneBot.loginInfo((r) => {
        assert.strictEqual(r.ok, false);
        assert.ok(/Access Token/.test(r.error) && /LLBot/.test(r.error), r.error);
    });
    // 非 JSON 的 403 也要按 Token 错误提示
    responder = () => ({ status: 403, body: "Forbidden" });
    OneBot.loginInfo((r) => assert.ok(/Access Token/.test(r.error), r.error));
});

test("接口报 failed → ok:false 且带原因", () => {
    responder = () => ({ status: 401, body: { status: "failed", retcode: 1403, message: "token验证失败" } });
    OneBot.loginInfo((r) => {
        assert.strictEqual(r.ok, false);
        assert.ok(/token验证失败/.test(r.error), r.error);
    });
});

test("非 JSON 应答 / 空应答 → 报错不抛异常", () => {
    responder = () => ({ status: 200, body: "<html>not onebot</html>" });
    OneBot.loginInfo((r) => assert.strictEqual(r.ok, false));
    responder = () => ({ status: 0, body: "" });
    OneBot.loginInfo((r) => assert.ok(/连不上/.test(r.error)));
});

test("好友 / 群列表规范化", () => {
    responder = () => ok([{ user_id: 2, nickname: "乙", remark: "" }, { user_id: 1, nickname: "甲", remark: "大甲" }]);
    // 按字符编码排序（V4 引擎里最稳妥的确定性顺序）：乙(4E59) 在 大(5927) 之前
    OneBot.friendList((r) => {
        eq(r.data.map((f) => f.name), ["乙", "大甲"]);
        assert.strictEqual(r.data[0].sub, "QQ 2");   // 无备注：显示 QQ 号
        assert.strictEqual(r.data[1].sub, "甲");     // 有备注：第二行显示昵称
    });
    responder = () => ok([{ group_id: 9, group_name: "班群", member_count: 42 }]);
    OneBot.groupList((r) => eq(r.data, [{ type: "group", id: "9", name: "班群", sub: "42 人" }]));
});

test("历史：POST 参数、CQ 码与分段数组都转成文本、自己/别人区分", () => {
    responder = (req) => {
        assert.strictEqual(req.method, "POST");
        assert.strictEqual(req.url, "http://192.168.1.10:3000/get_group_msg_history");
        assert.deepStrictEqual(bodyOf(req), { count: 20, group_id: 9 });
        return ok({
            messages: [
                { message_id: 11, time: 1700000000, sender_id: 10001, sender: { user_id: 10001, nickname: "我" },
                  // 参数里带转义括号的图片码 + @全体成员
                  message: "早&amp;[i]&#91;CQ:face,id=1&#93;[CQ:image,file=a&#91;1&#93;.jpg][CQ:at,qq=all]", raw_message: "" },
                { message_id: 12, time: 1700000001, sender_id: 2, sender: { user_id: 2, nickname: "乙" },
                  message: [{ type: "at", data: { qq: "10001" } }, { type: "text", data: { text: " 看[c]这个" } },
                            { type: "image", data: {} }, { type: "file", data: { name: "a.pdf" } }, { type: "unknown_thing", data: {} }] }
            ]
        });
    };
    OneBot.history({ type: "group", id: "9" }, 20, "10001", (r) => {
        assert.strictEqual(r.ok, true);
        eq(r.data.map((m) => m.text), ["早&[i][CQ:face,id=1][图片]@全体成员", "@10001 看[c]这个[图片][文件 a.pdf][unknown_thing]"]);
        eq(r.data.map((m) => m.self), [true, false]);
        eq(r.data.map((m) => m.key), ["11", "12"]);
        assert.strictEqual(r.data[0].id, 11); // 原始 id 保留原类型，撤回时原样传回
        assert.strictEqual(r.data[1].senderName, "乙");
    });
    responder = (req) => {
        assert.ok(/get_friend_msg_history$/.test(req.url));
        assert.deepStrictEqual(bodyOf(req), { count: 1, user_id: 2 });
        return ok({ messages: [] });
    };
    OneBot.history({ type: "friend", id: "2" }, 1, "10001", (r) => eq(r.data, []));
});

test("LLBot 消息形态：sender.card 优先、user_id 判定自己、message_id 为短 id", () => {
    responder = () => ok({ messages: [
        { self_id: 10001, user_id: 10001, time: 1700000100, message_id: 528001, message_seq: 12, post_type: "message_sent",
          sender: { user_id: 10001, nickname: "阿笔", card: "" }, message: [{ type: "text", data: { text: "我发的" } }], raw_message: "我发的" },
        { self_id: 10001, user_id: 2, time: 1700000101, message_id: 528002, message_seq: 13, post_type: "message",
          group_id: 9, sender: { user_id: 2, nickname: "乙昵称", card: "乙的群名片" },
          message: [{ type: "reply", data: { id: "528001" } }, { type: "at", data: { qq: "10001" } },
                    { type: "text", data: { text: " 收到" } }], raw_message: "[CQ:reply,id=528001][CQ:at,qq=10001] 收到" }
    ] });
    OneBot.history({ type: "group", id: "9" }, 20, "10001", (r) => {
        assert.strictEqual(r.ok, true);
        eq(r.data.map((m) => m.self), [true, false]);
        eq(r.data.map((m) => m.senderName), ["阿笔", "乙的群名片"]);
        eq(r.data.map((m) => m.text), ["我发的", "[回复]@10001 收到"]);
        eq(r.data.map((m) => m.id), [528001, 528002]);
    });
});

test("LLBot 业务错误（HTTP 200 + status failed）保留 retcode 与 message", () => {
    responder = () => ({ status: 200, body: { status: "failed", retcode: 1200, message: "发送消息失败", wording: "发送消息失败" } });
    OneBot.send({ type: "friend", id: "2" }, "测试", (r) => {
        assert.strictEqual(r.ok, false);
        assert.ok(/\(1200\)/.test(r.error) && /发送消息失败/.test(r.error), r.error);
    });
});

test("历史倒序返回时自动翻正", () => {
    responder = () => ok({ messages: [
        { message_id: "b", time: 200, sender_id: 2, sender: { nickname: "乙" }, message: "后" },
        { message_id: "a", time: 100, sender_id: 2, sender: { nickname: "乙" }, message: "先" }
    ] });
    OneBot.history({ type: "friend", id: "2" }, 5, "10001", (r) => eq(r.data.map((m) => m.text), ["先", "后"]));
});

test("发送 / 撤回：动作名与参数", () => {
    responder = (req) => {
        assert.deepStrictEqual(bodyOf(req), { message: "hi & [CQ:at,qq=all]", auto_escape: true, user_id: 2 });
        return ok({ message_id: 99 });
    };
    OneBot.send({ type: "friend", id: "2" }, "hi & [CQ:at,qq=all]", (r) => assert.strictEqual(r.ok, true));
    responder = (req) => {
        assert.strictEqual(req.url, "http://192.168.1.10:3000/send_group_msg");
        assert.deepStrictEqual(bodyOf(req), { message: "x", auto_escape: true, group_id: 9 });
        return ok({ message_id: 98 });
    };
    OneBot.send({ type: "group", id: "9" }, "x", (r) => assert.strictEqual(r.ok, true));
    responder = (req) => {
        assert.deepStrictEqual(bodyOf(req), { message_id: "-2099120600" });
        return ok(null);
    };
    OneBot.recall("-2099120600", (r) => assert.strictEqual(r.ok, true));
});

test("增量合并：新消息、窗口滑动、中途撤回", () => {
    const incoming = [
        { key: "2", time: 10 }, { key: "3", time: 11 }, { key: "4", time: 12 }, { key: "5", time: 13 }
    ];
    // 现有（新→旧）：5 3 2 1 → 1 从最旧端滑出，4 是新消息，没有撤回
    let d = OneBot.diff(["5", "3", "2", "1"], incoming);
    eq(d.drop, ["1"]);
    eq(d.recall, []);
    eq(d.prepend.map((m) => m.key), ["4"]);
    // 现有：5 4 3 2，新结果里 4 不见了（被撤回），同时来了 6
    d = OneBot.diff(["5", "4", "3", "2"], [
        { key: "2", time: 10 }, { key: "3", time: 11 }, { key: "5", time: 13 }, { key: "6", time: 14 }
    ]);
    eq(d.drop, []);
    eq(d.recall, ["4"]);
    eq(d.prepend.map((m) => m.key), ["6"]);
    // 首次加载 / 没有变化
    d = OneBot.diff([], incoming);
    assert.strictEqual(d.drop.length + d.recall.length, 0);
    assert.strictEqual(d.prepend.length, 4);
    d = OneBot.diff(["5", "4", "3", "2"], incoming);
    assert.strictEqual(d.drop.length + d.recall.length + d.prepend.length, 0);
});

test("配置合并与清洗", () => {
    const c = OneBot.merge(OneBot.defaults(), { pollInterval: "3", historyCount: 999, quick: "bad" });
    assert.strictEqual(c.pollInterval, 3);
    assert.strictEqual(c.historyCount, 50);
    eq(c.quick, OneBot.defaults().quick);
    eq(OneBot.merge(OneBot.defaults(), { quick: ["a", "", 3, "b"] }).quick, ["a", "b"]);
    assert.strictEqual(OneBot.merge(OneBot.defaults(), null).tzOffsetMinutes, 480);
});

test("时间标签按配置时区换算", () => {
    // 2023-11-14 22:13:20 UTC = 北京时间 11-15 06:13:20
    const ts = 1700000000;
    assert.strictEqual(OneBot.formatStamp(ts, 480).slice(-5), "06:13");
    assert.strictEqual(OneBot.formatStamp(ts, 0).slice(-5), "22:13");
    assert.ok(/^\d\d-\d\d \d\d:\d\d$/.test(OneBot.formatStamp(ts, 480)));
    // 今天的时间只显示时分
    assert.ok(/^\d\d:\d\d$/.test(OneBot.formatStamp(Math.floor(Date.now() / 1000), 480)));
});

test("未配置端点时直接报错，不发请求", () => {
    OneBot.init({ endpoint: "" });
    OneBot.loginInfo((r) => assert.ok(!r.ok && /未配置/.test(r.error)));
    assert.strictEqual(requests.length, 0);
});

test("脏数据被跳过", () => {
    responder = () => ok({ messages: [null, { time: 1 }, { message_id: 7, time: 1, sender_id: 1, message: "ok" }] });
    OneBot.history({ type: "friend", id: "1" }, 5, "10001", (r) => eq(r.data.map((m) => m.key), ["7"]));
});

test("超长消息被截断", () => {
    const long = "长".repeat(2000);
    responder = () => ok({ messages: [{ message_id: 1, time: 1, sender_id: 1, message: long }] });
    OneBot.history({ type: "friend", id: "1" }, 5, "10001", (r) => {
        assert.ok(r.data[0].text.length < 700);
        assert.ok(/内容过长/.test(r.data[0].text));
    });
});

console.log("\n" + passed + " 项通过");
