// QML 文件的静态自检（本机没有 Qt，无法真正加载）：node test/qml_check.js
// 1. 括号配对（忽略字符串和注释）
// 2. 根对象里的 function 体能被当作 JS 解析，且没有用到 Qt 5.15 的 V4 引擎不支持的语法（?. ??）
// 3. import "." 同目录的类型文件存在；没有 QtQuick.Controls
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const dir = path.join(__dirname, "..", "com.penmodsplugin.qq");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".qml"));
const pairs = { "{": "}", "[": "]", "(": ")" };
const close = { "}": "{", "]": "[", ")": "(" };
const BUILTIN = new Set(["Item", "Rectangle", "Text", "MouseArea", "ListView", "ListElement", "Flickable", "Grid",
    "Row", "Column", "Component", "Timer", "Connections", "Repeater", "ListModel", "AnchorAnimation", "State"]);
let failed = 0;

function fail(file, msg) {
    failed++;
    console.log("  FAIL " + file + ": " + msg);
}

for (const file of files) {
    const src = fs.readFileSync(path.join(dir, file), "utf8");
    const stack = [];
    let mode = "code"; // code | line | block | squote | dquote
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        const n = src[i + 1];
        if (mode === "line") { if (c === "\n") mode = "code"; continue; }
        if (mode === "block") { if (c === "*" && n === "/") { mode = "code"; i++; } continue; }
        if (mode === "squote") { if (c === "\\") i++; else if (c === "'") mode = "code"; continue; }
        if (mode === "dquote") { if (c === "\\") i++; else if (c === '"') mode = "code"; continue; }
        if (c === "/" && n === "/") { mode = "line"; i++; continue; }
        if (c === "/" && n === "*") { mode = "block"; i++; continue; }
        if (c === "'") { mode = "squote"; continue; }
        if (c === '"') { mode = "dquote"; continue; }
        if (pairs[c]) stack.push({ c, line: src.slice(0, i).split("\n").length });
        else if (close[c]) {
            const top = stack.pop();
            if (!top || top.c !== close[c]) fail(file, "第 " + src.slice(0, i).split("\n").length + " 行的 '" + c + "' 没有配对的 '" + (close[c]) + "'");
        }
    }
    while (stack.length) fail(file, "第 " + stack.pop().line + " 行的括号没有闭合");
    if (mode !== "code" && mode !== "line") fail(file, "未结束的 " + mode);

    // QML 的双引号字符串里可以包含 JS 的 ${}、转义无关紧要；这里只确认都是普通字符串
    if (/import\s+QtQuick\.Controls/.test(src)) fail(file, "用了 QtQuick.Controls");
    if (/\?\.|(?<![?])\?\?/.test(src)) fail(file, "用了 ?. 或 ??（Qt 5.15 的 V4 不支持）");

    const dirImport = src.match(/^import\s+"([^"]+)"/m);
    if (dirImport && dirImport[1] === ".") {
        for (const type of src.matchAll(/^\s{4}([A-Z][A-Za-z]+)\s*\{/gm)) {
            // 只查插件自己的类型；QtQuick 内置类型（Item / Rectangle / Timer…）跳过
            if (!BUILTIN.has(type[1]) && !fs.existsSync(path.join(dir, type[1] + ".qml"))) fail(file, "同目录类型 " + type[1] + ".qml 不存在");
        }
    }
    for (const js of src.matchAll(/^import\s+"([^"]+\.js)"\s+as\s+\w+/gm)) {
        if (!fs.existsSync(path.join(dir, js[1]))) fail(file, "脚本 " + js[1] + " 不存在");
    }

    // 根对象的 function 声明（4 空格缩进）：逐个编译，抓语法错误
    let count = 0;
    const re = /^    function (\w+)\(([^)]*)\) \{\r?\n([\s\S]*?)^    \}/gm;
    for (const m of src.matchAll(re)) {
        count++;
        try {
            new vm.Script("(function " + m[1] + "(" + m[2] + ") {\n" + m[3] + "\n})");
        } catch (e) {
            fail(file, "function " + m[1] + " 语法错误: " + e.message);
        }
    }
    console.log("  " + file + ": " + count + " 个函数");
}

console.log(failed ? "\n" + failed + " 处问题" : "\n静态检查通过");
process.exit(failed ? 1 : 0);
