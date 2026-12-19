#!/usr/bin/env sh
# 把 QQ 插件部署到词典笔（YDP02X + PenMods）并重启主进程。
#
#   sh deploy.sh                         # 推送全部文件（含 config.json）并重启
#   sh deploy.sh --no-restart            # 只推送，不重启
#   sh deploy.sh --keep-config           # 保留笔上已有的 config.json，不覆盖
#   QQ_ENDPOINT="http://<电脑IP>:3000" QQ_TOKEN="<LLBot Token>" sh deploy.sh
#                                        # 以 config.json 为底，写入 LLBot 地址与 Token 后推送
#   QQ_CONFIG="/path/to/my-config.json" sh deploy.sh
#                                        # 推送指定配置文件为设备上的 config.json
#   ADB="adb -s <serial>" sh deploy.sh   # 多设备时指定序列号
#
# 纯 QML 插件：没有 .so，不涉及交叉编译。普通文件直接覆盖是安全的。
# 插件目录是 /userdisk/PenMods/plugins/<id>（注意是 /userdisk）。
set -eu

cd "$(dirname "$0")"
SRC="com.penmodsplugin.qq"
ADB="${ADB:-adb}"
NO_RESTART=0
KEEP_CONFIG=0

usage() {
    cat <<'EOF'
把 QQ 插件部署到词典笔（YDP02X + PenMods）并重启主进程。

  sh deploy.sh                         # 推送全部文件（含 config.json）并重启
  sh deploy.sh --no-restart            # 只推送，不重启
  sh deploy.sh --keep-config           # 保留笔上已有的 config.json，不覆盖
  QQ_ENDPOINT="http://<电脑IP>:3000" QQ_TOKEN="<LLBot Token>" sh deploy.sh
                                       # 以 config.json 为底，写入 LLBot 地址与 Token 后推送
  QQ_CONFIG="/path/to/my-config.json" sh deploy.sh
                                       # 推送指定配置文件为设备上的 config.json
  ADB="adb -s <serial>" sh deploy.sh   # 多设备时指定序列号
EOF
}

for arg in "$@"; do
    case "$arg" in
        --no-restart) NO_RESTART=1 ;;
        --keep-config) KEEP_CONFIG=1 ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "error: 未知参数 $arg（可用：--no-restart、--keep-config）" >&2
            exit 2
            ;;
    esac
done

ID="$(python -c 'import json,sys;print(json.load(open(sys.argv[1],encoding="utf-8"))["id"])' "$SRC/metadata.json")"
DEST="/userdisk/PenMods/plugins/$ID"

TMP_CONFIG=""
cleanup() {
    if [ -n "$TMP_CONFIG" ] && [ -f "$TMP_CONFIG" ]; then
        rm -f "$TMP_CONFIG"
    fi
}
trap cleanup 0 1 2 3 15

# ── 解析要推送的 config.json ──
CFG_SRC=""
CFG_FROM=""
if [ "$KEEP_CONFIG" = 1 ]; then
    if [ -n "${QQ_CONFIG:-}" ] || [ -n "${QQ_ENDPOINT:-}" ] || [ -n "${QQ_TOKEN:-}" ]; then
        echo "warn      : --keep-config 生效，忽略 QQ_CONFIG / QQ_ENDPOINT / QQ_TOKEN" >&2
    fi
elif [ -n "${QQ_ENDPOINT:-}" ] || [ -n "${QQ_TOKEN:-}" ]; then
    # 以插件自带 config.json 为底，只覆盖显式传入的字段；未传入的字段保持原值
    TMP_CONFIG="$(mktemp "${TMPDIR:-/tmp}/penmods-qq-config.XXXXXX" 2>/dev/null || true)"
    [ -n "$TMP_CONFIG" ] || TMP_CONFIG="${TMPDIR:-/tmp}/penmods-qq-config.$$.json"
    QQ_ENDPOINT="${QQ_ENDPOINT:-}" QQ_TOKEN="${QQ_TOKEN:-}" python - "$SRC/config.json" "$TMP_CONFIG" <<'PY'
import json, os, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, encoding="utf-8") as f:
    cfg = json.load(f)
endpoint = os.environ.get("QQ_ENDPOINT", "").strip()
token = os.environ.get("QQ_TOKEN", "").strip()
if endpoint:
    cfg["endpoint"] = endpoint
if token:
    cfg["token"] = token
with open(dst, "w", encoding="utf-8", newline="\n") as f:
    json.dump(cfg, f, ensure_ascii=False, indent=4)
    f.write("\n")
PY
    CFG_SRC="$TMP_CONFIG"
    CFG_FROM="config.json + QQ_ENDPOINT/QQ_TOKEN"
elif [ -n "${QQ_CONFIG:-}" ]; then
    [ -f "$QQ_CONFIG" ] || { echo "error: QQ_CONFIG 指定的文件不存在: $QQ_CONFIG" >&2; exit 1; }
    CFG_SRC="$QQ_CONFIG"
    CFG_FROM="QQ_CONFIG=$QQ_CONFIG"
else
    CFG_SRC="$SRC/config.json"
    CFG_FROM="插件自带 config.json"
fi

if [ "$KEEP_CONFIG" != 1 ]; then
    [ -f "$CFG_SRC" ] || { echo "error: 缺少配置文件 $CFG_SRC" >&2; exit 1; }
    # 提前校验 JSON，避免把坏配置推到设备上
    python -c 'import json,sys;json.load(open(sys.argv[1],encoding="utf-8"))' "$CFG_SRC" \
        || { echo "error: 配置文件不是合法 JSON: $CFG_SRC" >&2; exit 1; }
fi

echo "plugin id : $ID"
echo "target    : $DEST"
if [ "$KEEP_CONFIG" = 1 ]; then
    echo "config    : 保留设备上现有文件"
else
    echo "config    : $CFG_FROM"
fi

$ADB shell "mkdir -p $DEST"

for f in metadata.json Main.qml Btn.qml Keyboard.qml OneBot.js; do
    [ -f "$SRC/$f" ] || { echo "error: 缺少 $SRC/$f" >&2; exit 1; }
    $ADB push "$SRC/$f" "$DEST/$f" >/dev/null
    echo "pushed    : $f"
done

if [ "$KEEP_CONFIG" != 1 ]; then
    $ADB push "$CFG_SRC" "$DEST/config.json" >/dev/null
    echo "pushed    : config.json"
fi

$ADB shell 'sync'

if [ "$NO_RESTART" != 1 ]; then
    $ADB shell 'killall YoudaoDictPen' || true
    echo "restarted : 主进程几秒内被守护进程拉起"
    echo "注意：等 pidof YoudaoDictPen 稳定（约 10 秒）再做下一次重启"
    echo
    echo "查日志（设备没有 logcat）："
    echo "  $ADB shell 'grep -E \"Found plugin|Failed to load|Auto-disabling\" \$(ls -t /userdata/applog/DictPen_*.log | head -1)'"
    echo "  $ADB shell 'grep -E \"ReferenceError|TypeError|Unable to assign|Cannot read|is not a function|component error\" \$(ls -t /userdata/applog/DictPen_*.log | head -1)'"
    echo "截图："
    echo "  $ADB shell 'touch /tmp/penmods_shot' && $ADB shell 'cat /tmp/penmods_shot.log' && $ADB pull /tmp/penmods_shot-0.png"
fi
