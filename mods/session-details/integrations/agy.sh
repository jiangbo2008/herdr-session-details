# Antigravity CLI kills a status-line command that misses its deadline, and Node's cold start alone
# can miss it on a busy host. Publish in the background so only the wrapped status line runs in front.
# Usage: sh agy.sh <node> [previous status-line command]
input=$(cat; printf x)
input=${input%x}
{ printf '%s' "$input" | "$1" "${0%/*}/agy.mjs"; } >/dev/null 2>&1 &
[ -z "$2" ] || printf '%s' "$input" | sh -c "$2"
