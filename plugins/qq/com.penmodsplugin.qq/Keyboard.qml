import QtQuick 2.12
import "."

// 全屏迷你键盘（纯 QML）：只在宿主系统键盘（qrc:/qml/YInputPage.qml）打不开时作为后备。
// 覆盖整个 320×170：顶栏 34 + 4 行按键（每行 8 格，每格 40×34）。
// 用法：
//   keyboard.open("标题", 初始文本, 是否掩码)
//   Keyboard { onAccepted: page.draft = text }
Rectangle {
    id: kb

    anchors.fill: parent
    z: 100
    visible: false
    color: "#000000"

    property string title: ""
    property string value: ""
    property bool mask: false
    property bool shift: false
    property bool symbols: false

    signal accepted(string text)
    signal cancelled()

    readonly property real cellW: width / 8
    readonly property real cellH: (height - 34) / 4

    function open(t, initial, maskInput) {
        title = t || "";
        value = initial || "";
        mask = !!maskInput;
        shift = false;
        symbols = false;
        visible = true;
    }

    function close() {
        visible = false;
    }

    // 按键表：字符串 = 直接输入的字符；{ k, w } = 功能键（w 占的格数）
    function keys() {
        if (symbols) {
            return [
                "0", "1", "2", "3", "4", "5", "6", "7",
                "8", "9", ".", ",", "?", "!", ":", ";",
                "@", "_", "-", "+", "/", "\\", "'", "\"",
                "ABC", "(", ")", { k: "space", w: 2 }, "=", "DEL", "OK"
            ];
        }
        var rows = [
            "q", "w", "e", "r", "t", "y", "u", "i",
            "o", "p", "a", "s", "d", "f", "g", "h",
            "j", "k", "l", "z", "x", "c", "v", "b",
            "SHIFT", "n", "m", { k: "space", w: 2 }, "SYM", "DEL", "OK"
        ];
        if (shift) {
            var out = [];
            for (var i = 0; i < rows.length; i++) {
                out.push(typeof rows[i] === "string" ? rows[i].toUpperCase() : rows[i]);
            }
            return out;
        }
        return rows;
    }

    function keyLabel(k) {
        if (typeof k === "string") return k;
        if (k.k === "space") return "空格";
        return k.k;
    }

    function keySpan(k) {
        return (typeof k !== "string" && k.w) ? k.w : 1;
    }

    function press(k) {
        var s = (typeof k === "string") ? k : k.k;
        if (s === "SHIFT") { shift = !shift; return; }
        if (s === "SYM") { symbols = true; return; }
        if (s === "ABC") { symbols = false; return; }
        if (s === "DEL") { value = value.slice(0, -1); return; }
        if (s === "space") { value += " "; return; }
        if (s === "OK") {
            var t = value;
            visible = false;
            accepted(t);
            return;
        }
        value += s;
        if (shift) shift = false;
    }

    // ── 顶栏：取消 / 预览 / 完成 ──
    Rectangle {
        id: topBar
        x: 0
        y: 0
        width: parent.width
        height: 34
        color: "#000000"

        Row {
            x: 4
            y: 3
            spacing: 4

            Btn {
                width: 52
                height: 28
                label: "取消"
                fontSize: 12
                onClicked: {
                    kb.visible = false;
                    kb.cancelled();
                }
            }

            Btn {
                width: 52
                height: 28
                label: "完成"
                fontSize: 12
                accent: kb.value.length > 0
                onClicked: kb.press("OK")
            }
        }

        Text {
            anchors.left: parent.left
            anchors.leftMargin: 116
            anchors.right: parent.right
            anchors.rightMargin: 4
            anchors.verticalCenter: parent.verticalCenter
            // 有内容显示内容（掩码模式下用 *）；没内容时把标题当提示语
            text: kb.value.length
                  ? (kb.mask ? new Array(kb.value.length + 1).join("*") : kb.value)
                  : (kb.title ? kb.title : "")
            textFormat: Text.PlainText
            font.pixelSize: 13
            color: kb.value.length ? "#e6e8ec" : "#9aa1ab"
            elide: Text.ElideLeft
        }
    }

    // ── 按键区 ──
    Grid {
        x: 0
        y: 34
        width: parent.width
        columns: 8

        Repeater {
            model: kb.keys()

            Item {
                width: kb.cellW * kb.keySpan(modelData)
                height: kb.cellH

                Rectangle {
                    anchors.centerIn: parent
                    width: Math.max(0, parent.width - 4)
                    height: Math.max(0, parent.height - 4)
                    radius: 5
                    // 字母 / 数字键 = 淡蓝底深色字；功能键（Aa / #+= / 删除 / ABC）= 深蓝底浅色字
                    readonly property bool isFn: modelData === "DEL" || modelData === "SHIFT"
                                                 || modelData === "SYM" || modelData === "ABC"
                    color: isFn ? (ma.pressed ? "#2f5f96" : "#1e3a5c")
                                : (ma.pressed ? "#7fbdf2" : "#a9d5ff")
                    border.width: 1
                    border.color: isFn ? "#3f6fa3" : (ma.pressed ? "#a9d5ff" : "#6fb5f0")

                    Text {
                        anchors.centerIn: parent
                        text: kb.keyLabel(modelData)
                        textFormat: Text.PlainText
                        font.pixelSize: 14
                        color: isFn ? "#cfe4ff" : "#06182b"
                    }
                }

                MouseArea {
                    id: ma
                    anchors.fill: parent
                    onClicked: kb.press(modelData)
                }
            }
        }
    }
}
