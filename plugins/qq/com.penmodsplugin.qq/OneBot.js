.pragma library
"use strict";

// OneBot v11 HTTP 客户端：纯 JS，只依赖 QML 自带的 XMLHttpRequest。
// 默认适配 LLBot（LuckyLilliaBot，原 LLOneBot）的 OneBot 11 插件 HTTP 服务
// （默认 127.0.0.1:3000，支持 Authorization: Bearer <Token>）；
// 同样的 HTTP 动作也兼容 NapCat / Lagrange.OneBot / go-cqhttp。
// 本文件不访问任何 QML 对象（.pragma library），配置通过 init() 注入。

var cfg = {};

var MAX_TEXT = 600; // 单条消息进入界面的最大字符数

var CQ_NAMES = {
    face: "表情",
    mface: "表情",
    image: "图片",
    record: "语音",
    video: "视频",
    file: "文件",
    reply: "回复",
    forward: "合并转发",
    json: "卡片消息",
    xml: "卡片消息",
    share: "链接"
};

function defaults() {
    return {
        endpoint: "",
        token: "",
        pollInterval: 5,
        historyCount: 20,
        tzOffsetMinutes: 480,
        quick: ["收到", "好的", "稍后回复你", "谢谢！", "我在用词典笔回复，打字慢请见谅", "现在不方便，晚点联系你"]
    };
}

function clampInt(value, min, max, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    n = Math.round(n);
    return Math.min(max, Math.max(min, n));
}

function trimStr(value) {
    if (value === undefined || value === null) return "";
    return String(value).replace(/^\s+|\s+$/g, "");
}

// 默认配置 + 用户配置（空值不覆盖）
function merge(base, override) {
    var out = {};
    var k;
    for (k in base) {
        if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
    }
    if (override && typeof override === "object") {
        for (k in override) {
            if (!Object.prototype.hasOwnProperty.call(override, k)) continue;
            if (override[k] === undefined || override[k] === null || override[k] === "") continue;
            out[k] = override[k];
        }
    }
    out.endpoint = trimStr(out.endpoint);
    out.token = trimStr(out.token);
    out.pollInterval = clampInt(out.pollInterval, 2, 60, 5);
    out.historyCount = clampInt(out.historyCount, 5, 50, 20);
    out.tzOffsetMinutes = clampInt(out.tzOffsetMinutes, -720, 840, 480);
    if (!Array.isArray(out.quick)) out.quick = defaults().quick;
    out.quick = out.quick.filter(function (s) { return typeof s === "string" && s !== ""; }).slice(0, 30);
    return out;
}

function init(settings) {
    cfg = merge(defaults(), settings || {});
}

// LLBot HTTP 服务把动作挂在根路径（/<action>），浏览器里复制来的地址常带
// ?access_token=...、/_events 或某个动作名；这里统一还原成 http://host:port。
var ENDPOINT_ACTION = /\/(?:get_login_info|get_friend_list|get_group_list|get_friend_msg_history|get_group_msg_history|send_private_msg|send_group_msg|delete_msg)$/i;

// "host:port" / "http://host:port/" / ".../_events" / ".../get_login_info?x=1" → "http://host:port"
function normalizeEndpoint(e) {
    var s = trimStr(e);
    if (!s) return "";
    if (s.indexOf("://") < 0) s = "http://" + s;
    s = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
    s = s.replace(/\/_events$/i, "").replace(ENDPOINT_ACTION, "");
    return s.replace(/\/+$/, "");
}

function describeError(res, status) {
    var why = trimStr(res && (res.message || res.wording || res.error));
    if (status === 403) why = "Access Token 校验失败，请检查 LLBot「OneBot 11 → HTTP 服务」的 Token";
    else if (!why) {
        if (status === 401) why = "缺少 Access Token";
        else if (status === 503) why = "LLBot 的 OneBot 11 HTTP 服务未启动或已停止";
        else if (status === 404) why = "接口不存在，请确认地址指向 LLBot 的 OneBot 11 HTTP 服务";
        else why = "HTTP " + (status || "无响应");
    }
    return "接口报错 " + (res.retcode !== undefined ? "(" + res.retcode + ") " : "") + why;
}

// r = { ok, data } 或 { ok:false, error, retcode }
function request(method, action, params, cb) {
    var base = normalizeEndpoint(cfg.endpoint);
    if (!base) {
        cb({ ok: false, error: "未配置 OneBot 接口地址" });
        return;
    }
    var m = String(method || "GET").toUpperCase();
    var url = base + "/" + action;
    var body = null;
    if (params && m !== "GET") body = JSON.stringify(params);

    var xhr = new XMLHttpRequest();
    xhr.open(m, url, true);
    if (cfg.token) xhr.setRequestHeader("Authorization", "Bearer " + cfg.token);
    if (body !== null) xhr.setRequestHeader("Content-Type", "application/json");

    xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        var status = Number(xhr.status) || 0;
        var text = xhr.responseText || "";
        if (!text) {
            if (status === 0) cb({ ok: false, error: "连不上 " + base + "，请确认 LLBot 已启动、已启用 OneBot 11 HTTP 服务且网络可达" });
            else if (status === 403) cb({ ok: false, error: describeError({}, status) });
            else cb({ ok: false, error: "接口返回空响应（HTTP " + status + "），请检查 LLBot 的 OneBot 11 服务日志" });
            return;
        }
        var res;
        try {
            res = JSON.parse(text);
        } catch (e) {
            if (status === 403) cb({ ok: false, error: describeError({}, status) });
            else cb({ ok: false, error: "接口地址返回的不是 OneBot 数据（HTTP " + status + "），请确认地址指向 LLBot 的 OneBot 11 HTTP 服务" });
            return;
        }
        if (!res || typeof res !== "object") {
            cb({ ok: false, error: "接口返回内容异常" });
            return;
        }
        if (res.status === "ok" || res.status === "async") {
            cb({ ok: true, data: res.data, async: res.status === "async" });
            return;
        }
        cb({ ok: false, error: describeError(res, status) });
    };
    xhr.send(body);
}

// ───────────────────────── 接口封装 ─────────────────────────

function loginInfo(cb) {
    request("GET", "get_login_info", null, function (r) {
        if (!r.ok) { cb(r); return; }
        cb({ ok: true, data: { id: String(r.data.user_id), nickname: String(r.data.nickname || "") } });
    });
}

function friendList(cb) {
    request("GET", "get_friend_list", null, function (r) {
        if (!r.ok) { cb(r); return; }
        var list = (r.data && r.data.length) ? r.data : [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var f = list[i] || {};
            var nick = String(f.nickname || "");
            var remark = String(f.remark || "");
            out.push({
                type: "friend",
                id: String(f.user_id),
                name: remark || nick || String(f.user_id),
                sub: (remark && nick) ? nick : "QQ " + f.user_id
            });
        }
        out.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
        cb({ ok: true, data: out });
    });
}

function groupList(cb) {
    request("GET", "get_group_list", null, function (r) {
        if (!r.ok) { cb(r); return; }
        var list = (r.data && r.data.length) ? r.data : [];
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var g = list[i] || {};
            out.push({
                type: "group",
                id: String(g.group_id),
                name: String(g.group_name || g.group_id),
                sub: (g.member_count ? g.member_count + " 人" : "QQ群 " + g.group_id)
            });
        }
        out.sort(function (a, b) { return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0); });
        cb({ ok: true, data: out });
    });
}

// 取某个会话最近的消息；data 为按时间升序（旧 → 新）的规范化消息数组
function history(session, count, myId, cb) {
    var action = session.type === "group" ? "get_group_msg_history" : "get_friend_msg_history";
    var params = { count: count || 20 };
    if (session.type === "group") params.group_id = Number(session.id);
    else params.user_id = Number(session.id);
    request("POST", action, params, function (r) {
        if (!r.ok) { cb(r); return; }
        var raw = (r.data && r.data.messages && r.data.messages.length) ? r.data.messages : [];
        cb({ ok: true, data: normalize(raw, myId) });
    });
}

function send(session, text, cb) {
    var action = session.type === "group" ? "send_group_msg" : "send_private_msg";
    var params = { message: text, auto_escape: true };
    if (session.type === "group") params.group_id = Number(session.id);
    else params.user_id = Number(session.id);
    request("POST", action, params, cb);
}

function recall(rawId, cb) {
    request("POST", "delete_msg", { message_id: rawId }, cb);
}

// ───────────────────────── 消息规范化 ─────────────────────────

// 原始 OneBot 消息 → { id(原类型), key(字符串), time, senderId, senderName, text, self }
function normalize(list, myId) {
    var out = [];
    var me = (myId === undefined || myId === null) ? "" : String(myId);
    for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (!m || m.message_id === undefined || m.message_id === null) continue;
        var senderId = "";
        if (m.sender_id !== undefined && m.sender_id !== null) senderId = String(m.sender_id);
        else if (m.user_id !== undefined && m.user_id !== null) senderId = String(m.user_id);
        else if (m.sender && m.sender.user_id !== undefined) senderId = String(m.sender.user_id);
        // LLBot 群消息同时给出 card（群名片）和 nickname（QQ 昵称），优先显示群名片
        var senderName = (m.sender && (m.sender.card || m.sender.nickname)) ? String(m.sender.card || m.sender.nickname) : "";
        out.push({
            id: m.message_id,
            key: String(m.message_id),
            time: Number(m.time) || 0,
            senderId: senderId,
            senderName: senderName,
            text: toText(m),
            self: me !== "" && senderId === me
        });
    }
    // 接口偶有倒序返回：保证输出按时间升序
    if (out.length >= 2 && out[0].time > out[out.length - 1].time) out.reverse();
    return out;
}

function toText(m) {
    var t = "";
    if (typeof m.message === "string") t = decodeCq(m.message);
    else if (m.message && typeof m.message === "object") t = segmentsToText(m.message);
    else if (typeof m.raw_message === "string") t = decodeCq(m.raw_message);
    return cleanText(t);
}

function segmentsToText(segments) {
    var parts = [];
    for (var i = 0; i < segments.length; i++) {
        var s = segments[i];
        if (!s || !s.type) continue;
        var d = s.data || {};
        switch (s.type) {
        case "text":
            parts.push(String(d.text || ""));
            break;
        case "at":
            parts.push("@" + (String(d.qq) === "all" ? "全体成员" : String(d.qq || "")));
            break;
        case "node":
            break;
        default:
            if (s.type === "file" && d.name) parts.push("[文件 " + d.name + "]");
            else parts.push(CQ_NAMES[s.type] ? "[" + CQ_NAMES[s.type] + "]" : "[" + s.type + "]");
        }
    }
    return parts.join("");
}

function cqParam(params, name) {
    if (!params) return "";
    var parts = params.split(",");
    for (var i = 0; i < parts.length; i++) {
        var kv = parts[i].split("=");
        if (unescapeCq(kv[0]) === name) return unescapeCq(kv.slice(1).join("="));
    }
    return "";
}

function unescapeCq(s) {
    return String(s)
        .replace(/&amp;/g, "&")
        .replace(/&#91;/g, "[")
        .replace(/&#93;/g, "]")
        .replace(/&#44;/g, ",");
}

// CQ 码参数里的 ] 以 &#93; 形式出现，匹配参数时要把它当成普通内容，不能提前结束
var CQ_CODE = /\[CQ:([A-Za-z_]+)((?:[^\]]|&#93;)*)\]/g;

function decodeCq(s) {
    var out = String(s).replace(CQ_CODE, function (all, type, rest) {
        var params = rest.charAt(0) === "," ? rest.slice(1) : rest;
        if (type === "at") return "@" + (cqParam(params, "qq") === "all" ? "全体成员" : cqParam(params, "qq"));
        if (type === "face" || type === "mface") return "[表情]";
        if (CQ_NAMES[type]) {
            if (type === "file" && cqParam(params, "name")) return "[文件 " + cqParam(params, "name") + "]";
            return "[" + CQ_NAMES[type] + "]";
        }
        return "[" + type + "]";
    });
    return unescapeCq(out);
}

function cleanText(t) {
    var s = String(t).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/g, "");
    if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT) + "…（内容过长，请在手机上查看）";
    return s;
}

// ───────────────────────── 增量合并 ─────────────────────────

// existing：界面里现有的 key 列表（新 → 旧）；incoming：刚拉到的消息（旧 → 新）
// 返回 { prepend(新消息，旧→新), recall(中途消失的 key), drop(因窗口滑动从最旧端移除的 key) }
function diff(existing, incoming) {
    var inSet = {};
    var i;
    for (i = 0; i < incoming.length; i++) inSet[incoming[i].key] = true;
    var exSet = {};
    for (i = 0; i < existing.length; i++) exSet[existing[i]] = true;

    var drop = [];
    for (i = existing.length - 1; i >= 0; i--) {
        if (inSet[existing[i]]) break;
        drop.push(existing[i]);
    }
    var recall = [];
    for (i = 0; i < existing.length - drop.length; i++) {
        if (!inSet[existing[i]]) recall.push(existing[i]);
    }
    var prepend = [];
    for (i = 0; i < incoming.length; i++) {
        if (!exSet[incoming[i].key]) prepend.push(incoming[i]);
    }
    return { prepend: prepend, recall: recall, drop: drop };
}

// 消息时间戳（秒）→ 界面时间标签；设备时区不可靠，按配置的时区偏移手工换算
function formatStamp(ts, tzOffsetMinutes) {
    var d = new Date((Number(ts) + tzOffsetMinutes * 60) * 1000);
    function p(n) { return n < 10 ? "0" + n : String(n); }
    var hm = p(d.getUTCHours()) + ":" + p(d.getUTCMinutes());
    var now = new Date(Date.now() + tzOffsetMinutes * 60 * 1000);
    var sameDay = d.getUTCFullYear() === now.getUTCFullYear()
        && d.getUTCMonth() === now.getUTCMonth()
        && d.getUTCDate() === now.getUTCDate();
    return sameDay ? hm : p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) + " " + hm;
}
