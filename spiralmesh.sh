#!/bin/sh
set -eu
cd "$(dirname "$0")"
runtime=./runtime/linux-x64/node
if [ ! -x "$runtime" ]; then chmod u+x "$runtime"; fi
case "${1:-}" in
  '') exec "$runtime" bin/spiralmesh.mjs --workspace --beta1 --open-browser ;;
  verify) shift; exec "$runtime" verify.mjs "$@" ;;
  connect)
    case "${2:-}:${3:-}:${4:-}" in
      codex::|claude::) exec "$runtime" bin/terminal-setup.mjs --client "$2" --scope user ;;
      codex:--apply:|claude:--apply:) exec "$runtime" bin/terminal-setup.mjs --client "$2" --scope workspace --apply ;;
    esac ;;
esac
echo 'Use sh spiralmesh.sh to start, sh spiralmesh.sh verify to check, or sh spiralmesh.sh connect codex (or connect claude) to print the line that adds SPIRALMESH to that app. Add --apply to prepare its SPIRALMESH Workbench folder instead. Connect AIs in the app shows the same.' >&2
exit 2
