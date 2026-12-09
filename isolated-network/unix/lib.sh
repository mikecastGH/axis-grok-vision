# Shared helpers for install.sh, uninstall.sh and smoke-test.sh (macOS and Linux).
# Written for bash 3.2 (the /bin/bash that ships with macOS) and newer.

AGV_OS="$(uname -s)"
case "$AGV_OS" in
  Darwin) AGV_PLATFORM=macos ;;
  Linux) AGV_PLATFORM=linux ;;
  *) echo "Unsupported system: $AGV_OS (macOS or Linux only)." >&2; exit 1 ;;
esac

die() { echo "Error: $*" >&2; exit 1; }

is_ipv4() {
  local ip="$1" a b c d extra o
  case "$ip" in ''|*[!0-9.]*|.*|*.|*..*) return 1 ;; esac
  IFS=. read -r a b c d extra <<EOF2
$ip
EOF2
  [ -n "$d" ] && [ -z "$extra" ] || return 1
  for o in "$a" "$b" "$c" "$d"; do
    [ ${#o} -le 3 ] || return 1
    case "$o" in 0?*) return 1 ;; esac
    [ "$o" -le 255 ] 2>/dev/null || return 1
  done
  return 0
}

# Tool instance names become file, unit and label names: lowercase letters, digits, dashes.
is_name() { case "$1" in ''|*[!a-z0-9-]*|-*) return 1 ;; esac; [ ${#1} -le 40 ]; }

lower() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }

# Default install folder and service identifiers for a tool name and scope.
default_prefix() { # name scope
  if [ "$AGV_PLATFORM" = macos ]; then
    if [ "$2" = user ]; then echo "$HOME/Library/Application Support/AGV/$1"; else echo "/usr/local/agv/$1"; fi
  else
    echo "/opt/agv/$1"
  fi
}
launchd_label() { echo "local.agv.$1"; }
launchd_plist() { # name scope
  if [ "$2" = user ]; then echo "$HOME/Library/LaunchAgents/$(launchd_label "$1").plist"; else echo "/Library/LaunchDaemons/$(launchd_label "$1").plist"; fi
}
launchd_domain() { if [ "$1" = user ]; then echo "gui/$(id -u)"; else echo system; fi; }
systemd_unit() { echo "/etc/systemd/system/$1.service"; }
nft_table() { echo "agv_$(printf '%s' "$1" | tr '-' '_')"; }

# Is anything listening on addr:port? Uses ss (Linux) or lsof (macOS); never connects.
is_listening() { # addr port
  listen_addrs "$2" | grep -qx "$1:$2"
}
listen_addrs() { # port -> one "address:port" per listening socket
  if [ "$AGV_PLATFORM" = linux ]; then
    ss -Hltn "sport = :$1" 2>/dev/null | awk '{print $4}'
  else
    lsof -nP -iTCP:"$1" -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $9}'
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}
