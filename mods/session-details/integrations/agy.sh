# Antigravity CLI kills a status-line command that misses its deadline, and Node's cold start alone
# can miss it on a busy host. Publish in the background so only the wrapped status line runs in front.
# Usage: sh /path/to/agy.sh <node> [previous status-line command]
input=$(cat; printf x)
input=${input%x}
# Only a Herdr terminal has a panel to publish to. agy calls this every few seconds while it works,
# and each Node start costs about a second of CPU, so an input is published only if no newer one
# arrives within two seconds. The one file per terminal is private and left to the system's temp cleanup.
if [ -n "$HC_TERMINAL_ID" ]; then
  latest="${TMPDIR:-/tmp}/herdr-session-details-agy-$(id -u)-$HC_TERMINAL_ID"
  (umask 077 && printf '%s' "$input" > "$latest.$$") && mv -f "$latest.$$" "$latest"
  {
    sleep 2
    current=$(cat "$latest"; printf x)
    [ "${current%x}" = "$input" ] && printf '%s' "$input" | "$1" "$(dirname "$0")/agy.mjs"
  } >/dev/null 2>&1 &
fi
[ -z "$2" ] || printf '%s' "$input" | sh -c "$2"
