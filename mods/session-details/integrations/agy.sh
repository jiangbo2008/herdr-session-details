# Antigravity CLI kills a status-line command that misses its deadline, and Node's cold start alone
# can miss it on a busy host. Publish in the background so only the wrapped status line runs in front.
# Usage: sh /path/to/agy.sh <node> [previous status-line command]
input=$(cat; printf x)
input=${input%x}
# Only a Herdr terminal has a panel to publish to.
if [ -n "$HC_TERMINAL_ID" ]; then
  { printf '%s' "$input" | "$1" "$(dirname "$0")/agy.mjs"; } >/dev/null 2>&1 &
fi
[ -z "$2" ] || printf '%s' "$input" | sh -c "$2"
