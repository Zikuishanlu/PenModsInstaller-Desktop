import QtQuick 2.12

// 通用按钮：纯黑背景上的淡蓝色按钮，不依赖 QtQuick.Controls。
// 状态：普通 = 淡蓝底深色字；按下 = 深一档的蓝；accent（选中 / 主操作）= 亮蓝底白字；不可用 = 深灰。
// 用法：Btn { label: "发送"; accent: true; onClicked: ... }
Rectangle {
    id: btn

    property string label: ""
    property bool accent: false
    property int fontSize: 13

    signal clicked()

    readonly property color normalBg: "#a9d5ff"
    readonly property color normalBorder: "#6fb5f0"
    readonly property color normalText: "#06182b"
    readonly property color pressedBg: "#7fbdf2"
    readonly property color accentBg: "#2f9bff"
    readonly property color accentBorder: "#9fd2ff"
    readonly property color accentPressedBg: "#1f7fd6"
    readonly property color accentText: "#ffffff"
    readonly property color disabledBg: "#1a1c20"
    readonly property color disabledBorder: "#2a2d33"
    readonly property color disabledText: "#6b7280"

    implicitWidth: Math.max(44, labelText.implicitWidth + 16)
    implicitHeight: 36
    radius: 6
    color: !enabled ? disabledBg
         : accent ? (ma.pressed ? accentPressedBg : accentBg)
         : ma.pressed ? pressedBg : normalBg
    border.width: 1
    border.color: !enabled ? disabledBorder
                 : accent ? accentBorder
                 : ma.pressed ? normalBg : normalBorder

    Text {
        id: labelText
        anchors.centerIn: parent
        width: Math.max(0, btn.width - 8)
        horizontalAlignment: Text.AlignHCenter
        elide: Text.ElideRight
        text: btn.label
        textFormat: Text.PlainText
        font.pixelSize: btn.fontSize
        color: !btn.enabled ? disabledText : btn.accent ? btn.accentText : btn.normalText
    }

    MouseArea {
        id: ma
        anchors.fill: parent
        enabled: btn.enabled
        onClicked: btn.clicked()
    }
}
