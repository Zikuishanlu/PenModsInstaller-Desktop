#!/usr/bin/env sh
# 把 QQ 插件部署到词典笔（YDP02X + PenMods）并重启主进程。
#
#   sh deploy.sh                 # 推送全部文件并重启
#   sh deploy.sh --no-restart    # 只推送，不重启
#   ADB="adb -s <serial>" sh deploy.sh
#
# 纯 QML 插件：没有 .so，不涉及交叉编译。普通文件直接覆盖是安全的。
# 插件目录是 /userdisk/PenMods/plugins/<id>（注意是 /userdisk）。
set -eu

cd "$(dirname "$0")"
SRC="com.penmodsplugin.qq"
ADB="${ADB:-adb}"

ID="$(python -c 'import json,sys;print(json.load(open(sys.argv[1],encoding="utf-8"))["id"])' "$SRC/metadata.json")"
DEST="/userdisk/PenMods/plugins/$ID"

echo "plugin id : $ID"
echo "target    : $DEST"
"$ADB" shell "mkdir -p $DEST"

# 只推运行期文件；config.json 会覆盖笔上已有的配置，不想覆盖就先把它从列表里去掉
for f in metadata.json config.json Main.qml Btn.qml Keyboard.qml OneBot.js; do
    [ -f "$SRC/$f" ] || { echo "error: 缺少 $SRC/$f" >&2; exit 1; }
    "$ADB" push "$SRC/$f" "$DEST/$f" >/dev/null
    echo "pushed    : $f"
done

"$ADB" shell 'sync'

if [ "${1:-}" != "--no-restart" ]; then
    "$ADB" shell 'killall YoudaoDictPen' || true
    echo "restarted : 主进程几秒内被守护进程拉起"
    echo "注意：等 pidof YoudaoDictPen 稳定（约 10 秒）再做下一次重启"
    echo
    echo "查日志（设备没有 logcat）："
    echo "  $ADB shell 'grep -E \"Found plugin|Failed to load|Auto-disabling\" \$(ls -t /userdata/applog/DictPen_*.log | head -1)'"
    echo "  $ADB shell 'grep -E \"ReferenceError|TypeError|Unable to assign|Cannot read|is not a function|component error\" \$(ls -t /userdata/applog/DictPen_*.log | head -1)'"
    echo "截图："
    echo "  $ADB shell 'touch /tmp/penmods_shot' && $ADB shell 'cat /tmp/penmods_shot.log' && $ADB pull /tmp/penmods_shot-0.png"
fi
