#!/bin/zsh
set -eu

script_dir="${0:A:h}"
node_bin="$(command -v node || true)"
if [[ -z "$node_bin" ]]; then
  node_bin="/Applications/ChatGPT.app/Contents/Resources/node"
fi
if [[ ! -x "$node_bin" ]]; then
  print "未找到 Node.js。"
  exit 1
fi

config_dir="$HOME/.config/shop-tv-remote"
log="$config_dir/server.log"
label="local.shop-tv-remote"
mkdir -p "$config_dir"
if ! launchctl list "$label" >/dev/null 2>&1; then
  : > "$log"
  launchctl submit -l "$label" -o "$log" -e "$log" -- "$node_bin" "$script_dir/server.mjs"
fi
for attempt in {1..30}; do
  address="$(awk '/^TV remote listening at / { address=$5 } END { print address }' "$log" 2>/dev/null || true)"
  if [[ -n "$address" ]] && curl --noproxy '*' -fsS --max-time 1 "$address" >/dev/null 2>&1; then
    token="$(< "$config_dir/access-key")"
    open "${address}#key=${token}"
    exit 0
  fi
  sleep 0.2
done
print "遥控器未能启动。日志文件 $log"
exit 1
