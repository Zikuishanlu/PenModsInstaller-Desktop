// LLBot 契约测试：起一个本地 HTTP 服务，按 LLBot OneBot 11 插件的真实响应/鉴权/动作
// 规则应答，再用 Node 的 http 模块模拟 QML 的 XMLHttpRequest，跑一遍完整收发链路。
//   node test/test_llbot_contract.js
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const { URL } = require("url");

const TOKEN = "llbot-token";
const SELF_ID = 10001;
const state = { calls: [], sent: [], nextId: 600001 };

function ok(data) {
    return { status: 200, body: { status: "ok", retcode: 0, data, message: "", wording: "" } };
}
function failed(retcode, message, httpStatus = 200) {
    return { status: httpStatus, body: { status: "failed", retcode, data: null, message, wording: message } };
}

function llbotMessage({ id, seq, time, senderId, nickname, card, groupId, segments, raw }) {
    const msg = {
        self_id: SELF_ID,
        user_id: senderId,
        time,
        message_id: id,
        message_seq: seq,
        message_type: groupId ? "group" : "private",
        sender: { user_id: senderId, nickname },
        raw_message: raw,
        message: segments,
        message_format: "array",
        post_type: senderId === SELF_ID ? "message_sent" : "message",
        sub_type: groupId ? "normal" : "friend"
    };
    if (groupId) msg.group_id = groupId;
    if (groupId && card !== undefined) msg.sender.card = card;
    return msg;
}

function handle(req, res, rawBody) {
    const url = new URL(req.url, "http://127.0.0.1");
    const action = url.pathname.replace(/^\/+/, "");
    const entry = { method: req.method, action, auth: req.headers.authorization || "", body: null };
    state.calls.push(entry);

    // LLBot OB11Http.authorize：Token 不匹配时 HTTP 403 + 仅 { message: "token verify failed" }
    if (entry.auth !== "Bearer " + TOKEN) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "token verify failed" }));
        return;
    }

    let body = {};
    if (req.method === "POST") {
        try {
            body = rawBody ? JSON.parse(rawBody) : {};
        } catch (e) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "failed", retcode: 400, data: null, message: "请求体解析失败", wording: "请求体解析失败" }));
            return;
        }
        entry.body = body;
    }

    let out;
    switch (action) {
    case "get_login_info":
        out = req.method === "GET" ? ok({ user_id: SELF_ID, nickname: "阿笔" }) : failed(1400, "请使用 GET");
        break;
    case "get_friend_list":
        out = ok([{ user_id: 2, nickname: "乙昵称", remark: "乙" }, { user_id: 3, nickname: "丙", remark: "" }]);
        break;
    case "get_group_list":
        out = ok([{ group_id: 9, group_name: "班群", member_count: 42, max_member_count: 200 }]);
        break;
    case "get_friend_msg_history":
        if (req.method !== "POST" || typeof body.count !== "number" || typeof body.user_id !== "number") {
            out = failed(1400, "参数错误");
            break;
        }
        out = ok({ messages: [
            llbotMessage({ id: 520001, seq: 1, time: 1700000000, senderId: 2, nickname: "乙昵称", segments: [{ type: "text", data: { text: "你好" } }], raw: "你好" }),
            llbotMessage({ id: 520002, seq: 2, time: 1700000010, senderId: SELF_ID, nickname: "阿笔", segments: [{ type: "text", data: { text: "你好呀" } }], raw: "你好呀" })
        ] });
        break;
    case "get_group_msg_history":
        if (req.method !== "POST" || typeof body.count !== "number" || typeof body.group_id !== "number") {
            out = failed(1400, "参数错误");
            break;
        }
        out = ok({ messages: [
            llbotMessage({ id: 530001, seq: 10, time: 1700000100, senderId: 2, nickname: "乙昵称", card: "乙的群名片", groupId: 9,
                segments: [{ type: "reply", data: { id: "520002" } }, { type: "at", data: { qq: String(SELF_ID) } }, { type: "text", data: { text: " 收到" } }],
                raw: "[CQ:reply,id=520002][CQ:at,qq=10001] 收到" }),
            llbotMessage({ id: 530002, seq: 11, time: 1700000110, senderId: SELF_ID, nickname: "阿笔", card: "", groupId: 9,
                segments: [{ type: "text", data: { text: "好的 [CQ:face,id=1]" } }], raw: "好的 [CQ:face,id=1]" })
        ] });
        break;
    case "send_private_msg":
    case "send_group_msg": {
        const target = action === "send_private_msg" ? body.user_id : body.group_id;
        if (req.method !== "POST" || typeof target !== "number" || typeof body.message !== "string" || body.auto_escape !== true) {
            out = failed(1400, "参数错误");
            break;
        }
        const messageId = state.nextId++;
        state.sent.push({ action, target, message: body.message, messageId });
        out = ok({ message_id: messageId });
        break;
    }
    case "delete_msg": {
        const hit = state.sent.find((m) => m.messageId === body.message_id);
        if (req.method !== "POST" || !hit) {
            out = failed(1200, `消息${body.message_id}不存在`);
            break;
        }
        hit.recalled = true;
        out = ok(null);
        break;
    }
    default:
        out = failed(404, `${action} API 不存在`, 404);
    }
    res.writeHead(out.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(out.body));
}

function makeXHRClass() {
    return class NodeXHR {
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
            const headers = Object.assign({}, this.headers);
            if (body !== null && body !== undefined) headers["Content-Length"] = Buffer.byteLength(body);
            const req = http.request(this.url, { method: this.method, headers }, (res) => {
                const chunks = [];
                res.on("data", (c) => chunks.push(c));
                res.on("end", () => {
                    this.status = res.statusCode;
                    this.responseText = Buffer.concat(chunks).toString("utf8");
                    this.readyState = 4;
                    if (this.onreadystatechange) this.onreadystatechange();
                });
            });
            req.on("error", () => {
                this.status = 0;
                this.responseText = "";
                this.readyState = 4;
                if (this.onreadystatechange) this.onreadystatechange();
            });
            if (body !== null && body !== undefined) req.write(body);
            req.end();
        }
    };
}

const source = fs.readFileSync(path.join(__dirname, "..", "com.penmodsplugin.qq", "OneBot.js"), "utf8")
    .replace(/^\.pragma library[^\n]*\n/, "");
const ctx = { XMLHttpRequest: makeXHRClass() };
vm.createContext(ctx);
vm.runInContext(source, ctx, { filename: "OneBot.js" });
const OneBot = ctx;

const call = (fn, ...args) => new Promise((resolve) => fn(...args, resolve));
const plain = (v) => JSON.parse(JSON.stringify(v));

async function main() {
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => handle(req, res, Buffer.concat(chunks).toString("utf8")));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
        // 1. 错误 Token：复现 LLBot 的 403 + {message:"token verify failed"}
        OneBot.init({ endpoint: base + "/?access_token=wrong#frag", token: "wrong-token" });
        let r = await call(OneBot.loginInfo);
        assert.strictEqual(r.ok, false);
        assert.ok(/Access Token/.test(r.error) && /LLBot/.test(r.error), r.error);

        // 2. 正确 Token + 从浏览器复制来的带 query / 末尾斜杠地址 → 归一化为根地址
        OneBot.init({ endpoint: "  " + base + "/?access_token=ignored#x  ", token: " " + TOKEN + " " });
        r = await call(OneBot.loginInfo);
        assert.strictEqual(r.ok, true, r.error);
        assert.deepStrictEqual(plain(r.data), { id: "10001", nickname: "阿笔" });
        assert.strictEqual(state.calls.at(-1).action, "get_login_info");
        assert.strictEqual(state.calls.at(-1).method, "GET");

        // 3. 好友 / 群列表
        r = await call(OneBot.friendList);
        // 列表按名称的字符编码排序：丙(U+4E19) 在 乙(U+4E59) 之前；有备注时第二行显示昵称
        assert.deepStrictEqual(plain(r.data.map((f) => [f.name, f.sub])), [["丙", "QQ 3"], ["乙", "乙昵称"]]);
        r = await call(OneBot.groupList);
        assert.deepStrictEqual(plain(r.data), [{ type: "group", id: "9", name: "班群", sub: "42 人" }]);

        // 4. 历史：LLBot 的短 message_id、数组消息段、群名片
        r = await call(OneBot.history, { type: "friend", id: "2" }, 20, SELF_ID);
        assert.strictEqual(r.ok, true, r.error);
        assert.strictEqual(state.calls.at(-1).action, "get_friend_msg_history");
        assert.deepStrictEqual(plain(state.calls.at(-1).body), { count: 20, user_id: 2 });
        assert.deepStrictEqual(plain(r.data.map((m) => [m.key, m.text, m.self])), [["520001", "你好", false], ["520002", "你好呀", true]]);

        r = await call(OneBot.history, { type: "group", id: "9" }, 20, SELF_ID);
        assert.strictEqual(state.calls.at(-1).action, "get_group_msg_history");
        assert.deepStrictEqual(plain(state.calls.at(-1).body), { count: 20, group_id: 9 });
        assert.deepStrictEqual(plain(r.data.map((m) => [m.senderName, m.text, m.self])), [
            ["乙的群名片", "[回复]@10001 收到", false],
            ["阿笔", "好的 [CQ:face,id=1]", true]
        ]);
        assert.deepStrictEqual(plain(r.data.map((m) => m.id)), [530001, 530002]);

        // 5. 发送：纯文本 + auto_escape=true，LLBot 原样发送不解析 CQ 码
        r = await call(OneBot.send, { type: "friend", id: "2" }, "hi & [CQ:at,qq=all]");
        assert.strictEqual(r.ok, true, r.error);
        assert.strictEqual(state.calls.at(-1).action, "send_private_msg");
        assert.deepStrictEqual(plain(state.calls.at(-1).body), { message: "hi & [CQ:at,qq=all]", auto_escape: true, user_id: 2 });
        const privateId = r.data.message_id;

        r = await call(OneBot.send, { type: "group", id: "9" }, "群消息");
        assert.strictEqual(r.ok, true, r.error);
        assert.strictEqual(state.calls.at(-1).action, "send_group_msg");
        assert.deepStrictEqual(plain(state.calls.at(-1).body), { message: "群消息", auto_escape: true, group_id: 9 });
        const groupId = r.data.message_id;

        // 6. 撤回：历史/发送返回的短 id 原样作为 delete_msg.message_id 传回
        r = await call(OneBot.recall, privateId);
        assert.strictEqual(r.ok, true, r.error);
        assert.deepStrictEqual(plain(state.calls.at(-1).body), { message_id: privateId });
        assert.strictEqual(state.sent.find((m) => m.messageId === privateId).recalled, true);

        // 7. 撤回不存在 / 已失效的消息 → 保留 LLBot 的业务错误
        r = await call(OneBot.recall, 999999);
        assert.strictEqual(r.ok, false);
        assert.ok(/\(1200\)/.test(r.error) && /不存在/.test(r.error), r.error);

        // 8. 未启动服务（关闭后）→ 连不上提示
        await new Promise((resolve) => server.close(resolve));
        r = await call(OneBot.loginInfo);
        assert.strictEqual(r.ok, false);
        assert.ok(/连不上/.test(r.error) && /LLBot/.test(r.error), r.error);

        console.log("LLBot HTTP 契约测试通过（鉴权、列表、历史、发送、撤回、错误映射）");
    } catch (e) {
        try { server.close(); } catch (_) { /* 已关闭 */ }
        throw e;
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
