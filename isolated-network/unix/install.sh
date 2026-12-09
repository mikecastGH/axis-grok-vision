#!/bin/bash
# Installs AgvProxy or AgvRelay on macOS (launchd) or Linux / Raspberry Pi OS (systemd).
#
#   sudo ./install.sh proxy --listen PC_IP --camera CAMERA_IP \
#        --allow YOUR_BROKER_HOST:8883,YOUR_BROKER_HOST:8084,YOUR_APP_HOST:443
#   sudo ./install.sh relay --listen PC_IP --camera CAMERA_IP \
#        --upstream https://YOUR_APP_HOST/api/ingest/snapshot
#
# Run ./install.sh --help for every option. Nothing here opens a window or a dialog; the only
# password prompt is sudo's, in your own terminal.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"

# Pinned official Go release for --fetch-go, with the SHA-256 values published on go.dev/dl.
# shellcheck disable=SC2034  # read through eval in fetch_go
GO_VERSION=1.27.5
GO_SHA256_darwin_arm64=fc3e42ad253316ca380b8c79650e5949a2070035240bcba14020400eef19d2b0
GO_SHA256_darwin_amd64=830cfc7aa9cac957f03908131bee2a0e0e5d5b22f1596e2b5dcdd8740e1ee597
GO_SHA256_linux_arm64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
GO_SHA256_linux_amd64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91

usage() {
  cat <<'EOF2'
Usage:
  install.sh proxy --listen IP --camera IP --allow HOST:PORT[,HOST:PORT...] [options]
  install.sh relay --listen IP --camera IP --upstream https://HOST/api/ingest/snapshot [options]

Required:
  --listen IP        IPv4 address of this computer on the camera network (the tool binds only to it)
  --camera IP        the camera's IPv4 address (the only source the tool serves)
  --allow LIST       proxy: comma-separated host:port pairs the camera may tunnel to
  --upstream URL     relay: your app's snapshot ingest URL (https only)

Options:
  --port N           listen port (default 3128 for the proxy, 8443 for the relay)
  --name NAME        instance name: service, label and folder name (default agvproxy / agvrelay)
  --prefix DIR       install folder (default: /opt/agv/NAME on Linux, /usr/local/agv/NAME on macOS,
                     ~/Library/Application Support/AGV/NAME for --scope user)
  --scope SCOPE      system (default): starts at boot, needs sudo.
                     user (macOS only): a LaunchAgent for your login session, no sudo.
  --service-user U   Linux: account the service runs as (default agvhelper, created if missing)
  --bin-dir DIR      use prebuilt agvproxy/agvrelay binaries from DIR (see build.sh) instead of building
  --go PATH          Go toolchain to build with (default: go on PATH or a common install location)
  --fetch-go         download the official Go $GO_VERSION toolchain into this folder (checksum-verified)
  --no-firewall      Linux: do not add the nftables / ufw rule
EOF2
}

[ $# -ge 1 ] || { usage; exit 2; }
TOOL="$1"; shift
case "$TOOL" in proxy|relay) ;; -h|--help) usage; exit 0 ;; *) usage; exit 2 ;; esac

LISTEN="" CAMERA="" ALLOW="" UPSTREAM="" PORT="" NAME="" PREFIX="" SCOPE=system
SVC_USER=agvhelper BIN_DIR="" GO_BIN="" FETCH_GO=0 FIREWALL=1
while [ $# -gt 0 ]; do
  case "$1" in
    --listen) LISTEN="${2:-}"; shift 2 ;;
    --camera) CAMERA="${2:-}"; shift 2 ;;
    --allow) ALLOW="${2:-}"; shift 2 ;;
    --upstream) UPSTREAM="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --prefix) PREFIX="${2:-}"; shift 2 ;;
    --scope) SCOPE="${2:-}"; shift 2 ;;
    --service-user) SVC_USER="${2:-}"; shift 2 ;;
    --bin-dir) BIN_DIR="${2:-}"; shift 2 ;;
    --go) GO_BIN="${2:-}"; shift 2 ;;
    --fetch-go) FETCH_GO=1; shift ;;
    --no-firewall) FIREWALL=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

# ---- validate -----------------------------------------------------------------------------
BIN="agv$TOOL"
[ -n "$NAME" ] || NAME="$BIN"
is_name "$NAME" || die "--name must be lowercase letters, digits and dashes (got '$NAME')."
is_ipv4 "$LISTEN" || die "--listen must be an IPv4 address."
is_ipv4 "$CAMERA" || die "--camera must be an IPv4 address."
if [ -z "$PORT" ]; then if [ "$TOOL" = proxy ]; then PORT=3128; else PORT=8443; fi; fi
case "$PORT" in ''|*[!0-9]*) die "--port must be a number." ;; esac
{ [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ]; } || die "--port must be 1-65535."
case "$SCOPE" in system|user) ;; *) die "--scope must be system or user." ;; esac
[ "$SCOPE" = user ] && [ "$AGV_PLATFORM" != macos ] && die "--scope user is for macOS. On Linux use the default system scope."
case "$SVC_USER" in ''|root|*[!a-z0-9_-]*) die "--service-user must be a plain account name other than root." ;; esac
TARGETS=""
if [ "$TOOL" = proxy ]; then
  [ -n "$ALLOW" ] || die "--allow is required for the proxy."
  for t in $(printf '%s' "$ALLOW" | tr ',' ' '); do
    t="$(lower "$t")"
    case "$t" in *[!a-z0-9.:-]*|:*|*:) die "--allow entries must look like host:port (got '$t')." ;; esac
    h="${t%:*}"; p="${t##*:}"
    { [ -n "$h" ] && [ "$h" != "$t" ] && case "$p" in ''|*[!0-9]*) false ;; *) [ ${#p} -le 5 ] ;; esac; } \
      || die "--allow entries must look like host:port (got '$t')."
    case "$h" in *:*) die "--allow entries must look like host:port (got '$t')." ;; esac
    p=$((10#$p))
    { [ "$p" -ge 1 ] && [ "$p" -le 65535 ]; } || die "--allow port out of range in '$t'."
    t="$h:$p"
    TARGETS="$TARGETS$t
"
  done
else
  case "$UPSTREAM" in https://*/api/ingest/snapshot) ;; *) die "--upstream must start with https:// and end with /api/ingest/snapshot." ;; esac
  case "$UPSTREAM" in *[!A-Za-z0-9._~:/?#@!\$\&\'\(\)*+,\;=%-]*) die "--upstream contains characters that are not allowed in a URL." ;; esac
fi

if [ "$SCOPE" = system ]; then
  [ "$(id -u)" -eq 0 ] || die "a system install needs root. Run it again with sudo in front:  sudo $0 $TOOL ..."
else
  [ "$(id -u)" -ne 0 ] || die "--scope user installs for your own account. Run it without sudo."
fi
[ -n "$PREFIX" ] || PREFIX="$(default_prefix "$NAME" "$SCOPE")"
case "$PREFIX" in /*) ;; *) die "--prefix must be an absolute path." ;; esac
case "$PREFIX" in /|/usr|/usr/local|/opt|/etc|/var|/home|/Users|/Library|"$HOME") die "--prefix '$PREFIX' is too broad; use a folder of its own." ;; esac
if [ -e "$PREFIX" ] && [ ! -f "$PREFIX/.agv-install" ] && [ -n "$(ls -A "$PREFIX" 2>/dev/null)" ]; then
  die "$PREFIX exists, is not empty and was not created by this installer. Pick another --prefix."
fi
if [ -f "$PREFIX/.agv-install" ] && ! grep -qx "tool=$TOOL" "$PREFIX/.agv-install"; then
  die "$PREFIX holds a different AGV tool. Pick another --prefix or --name."
fi

# macOS firewall: a user-session helper on a network address could make macOS show an
# "accept incoming connections?" dialog. Refuse that instead of risking a dialog.
ALF_ON=0
if [ "$AGV_PLATFORM" = macos ] && [ -x /usr/libexec/ApplicationFirewall/socketfilterfw ]; then
  /usr/libexec/ApplicationFirewall/socketfilterfw --getglobalstate 2>/dev/null | grep -qi 'enabled' && ALF_ON=1
fi
if [ "$SCOPE" = user ] && [ "$ALF_ON" = 1 ] && [ "$LISTEN" != 127.0.0.1 ]; then
  die "the macOS firewall is on, and a --scope user helper on $LISTEN could pop up a firewall dialog. Use --scope system (with sudo), or 127.0.0.1 for a local test."
fi

# Port already taken by something else?
if is_listening "$LISTEN" "$PORT" || is_listening 0.0.0.0 "$PORT" || is_listening '*' "$PORT"; then
  OURS=0
  if [ "$AGV_PLATFORM" = linux ] && [ -f "$(systemd_unit "$NAME")" ]; then OURS=1; fi
  if [ "$AGV_PLATFORM" = macos ] && [ -f "$(launchd_plist "$NAME" "$SCOPE")" ]; then OURS=1; fi
  [ "$OURS" = 1 ] || die "port $PORT is already in use on this computer. Pick another --port."
fi

# ---- binaries -----------------------------------------------------------------------------
WORK="$(mktemp -d "${TMPDIR:-/tmp}/agv-install.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

goarch() { case "$(uname -m)" in arm64|aarch64) echo arm64 ;; x86_64|amd64) echo amd64 ;; *) echo "" ;; esac; }

fetch_go() {
  local os arch sumvar want url tgz
  os="$(uname -s | tr 'A-Z' 'a-z')"; arch="$(goarch)"
  [ -n "$arch" ] || die "no pinned Go download for $(uname -m). Install Go yourself and pass --go."
  sumvar="GO_SHA256_${os}_${arch}"; eval "want=\${$sumvar:-}"
  [ -n "$want" ] || die "no pinned Go download for $os/$arch."
  url="https://go.dev/dl/go$GO_VERSION.$os-$arch.tar.gz"
  tgz="$WORK/go.tgz"
  echo "Downloading Go $GO_VERSION for $os/$arch from go.dev ..."
  curl -fsSL --proto '=https' --tlsv1.2 -o "$tgz" "$url" || die "download failed: $url"
  [ "$(sha256_of "$tgz")" = "$want" ] || die "checksum mismatch for $url. Not using it."
  rm -rf "$HERE/.go"
  mkdir -p "$HERE/.go"
  tar -xzf "$tgz" -C "$HERE/.go"
  if [ -n "${SUDO_UID:-}" ]; then chown -R "$SUDO_UID:${SUDO_GID:-$SUDO_UID}" "$HERE/.go"; fi
  GO_BIN="$HERE/.go/go/bin/go"
  echo "Go $GO_VERSION unpacked in $HERE/.go (checksum OK). Delete that folder any time."
}

find_go() {
  [ -n "$GO_BIN" ] && { [ -x "$GO_BIN" ] || die "--go $GO_BIN is not an executable."; return; }
  [ "$FETCH_GO" = 1 ] && { fetch_go; return; }
  local c
  for c in "$(command -v go 2>/dev/null || true)" "$HERE/.go/go/bin/go" /usr/local/go/bin/go /opt/homebrew/bin/go /usr/lib/go/bin/go "${SUDO_USER:+$(eval echo "~$SUDO_USER")/go/bin/go}"; do
    [ -n "$c" ] && [ -x "$c" ] && { GO_BIN="$c"; return; }
  done
  die "Go was not found. Re-run with --fetch-go to download the official toolchain into this folder (no sudo or Homebrew needed for it), pass --go /path/to/go, or use --bin-dir with prebuilt binaries from build.sh."
}

if [ -n "$BIN_DIR" ]; then
  [ -x "$BIN_DIR/$BIN" ] || die "$BIN_DIR/$BIN not found or not executable."
  cp "$BIN_DIR/$BIN" "$WORK/$BIN"
else
  find_go
  echo "Building $BIN with $("$GO_BIN" version 2>/dev/null || echo "$GO_BIN") ..."
  # CGO off: a pure Go build needs no C compiler, so macOS never asks to install developer tools.
  ( cd "$HERE" && env CGO_ENABLED=0 GOTOOLCHAIN=local GOPROXY=off GOFLAGS=-mod=mod \
      GOCACHE="$WORK/gocache" GOPATH="$WORK/gopath" HOME="$WORK" \
      "$GO_BIN" build -trimpath -ldflags "-s -w" -o "$WORK/$BIN" "./$BIN" ) || die "build failed."
fi
"$WORK/$BIN" -h >/dev/null 2>&1 || true

# ---- stop an older copy of this instance only ------------------------------------------
stop_service() {
  if [ "$AGV_PLATFORM" = linux ]; then
    if [ -f "$(systemd_unit "$NAME")" ]; then systemctl stop "$NAME.service" 2>/dev/null || true; fi
  else
    launchctl bootout "$(launchd_domain "$SCOPE")/$(launchd_label "$NAME")" 2>/dev/null || true
  fi
}
stop_service

# ---- files ---------------------------------------------------------------------------------
if [ "$AGV_PLATFORM" = linux ]; then
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    NOLOGIN=/usr/sbin/nologin; [ -x "$NOLOGIN" ] || NOLOGIN=/sbin/nologin
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell "$NOLOGIN" "$SVC_USER" \
      || die "could not create the service account $SVC_USER."
    echo "Created service account $SVC_USER."
  fi
  RUN_GROUP="$(id -gn "$SVC_USER")"
fi

umask 022
mkdir -p "$PREFIX/logs"
printf 'tool=%s\nname=%s\nscope=%s\n' "$TOOL" "$NAME" "$SCOPE" > "$PREFIX/.agv-install"
install -m 0755 "$WORK/$BIN" "$PREFIX/$BIN"

if [ "$TOOL" = proxy ]; then
  printf '# AgvProxy settings\nlisten_address=%s\nlisten_port=%s\n' "$LISTEN" "$PORT" > "$PREFIX/proxy.conf"
  { echo '# Exact host:port pairs the camera may open a CONNECT tunnel to (lowercase). Re-read on every connection.'; printf '%s' "$TARGETS"; } > "$PREFIX/allow.txt"
  printf "# Source IPs allowed to use the proxy: the camera's IP. Re-read on every connection.\n%s\n" "$CAMERA" > "$PREFIX/sources.txt"
else
  printf '# AgvRelay settings\nlisten_address=%s\nlisten_port=%s\nupstream_url=%s\n' "$LISTEN" "$PORT" "$UPSTREAM" > "$PREFIX/relay.conf"
  printf "# Source IPs allowed to use the HTTPS relay: the camera's IP. Re-read on every connection.\n%s\n" "$CAMERA" > "$PREFIX/relay-sources.txt"
  # Private CA and server certificate, generated here and never shipped.
  "$PREFIX/$BIN" gen-certs -dir "$PREFIX" -ip "$LISTEN" | tee "$WORK/certs.out"
fi

# Ownership and modes. Config: owner-writable, world-readable (like the Windows Users-read ACL).
if [ "$SCOPE" = user ]; then
  chmod 0700 "$PREFIX"
  chmod 0700 "$PREFIX/logs"
  [ -d "$PREFIX/certs" ] && chmod -R go-rwx "$PREFIX/certs"
elif [ "$AGV_PLATFORM" = linux ]; then
  chown -R root:root "$PREFIX"
  chmod 0755 "$PREFIX"
  chown "$SVC_USER:$RUN_GROUP" "$PREFIX/logs"; chmod 0750 "$PREFIX/logs"
  if [ -d "$PREFIX/certs" ]; then
    chown root:"$RUN_GROUP" "$PREFIX/certs" "$PREFIX/certs/relay-server.key"
    chmod 0750 "$PREFIX/certs"; chmod 0640 "$PREFIX/certs/relay-server.key"
    chown -R root:root "$PREFIX/certs/ca"; chmod 0700 "$PREFIX/certs/ca"; chmod 0600 "$PREFIX/certs/ca/ca.key"
  fi
else
  # macOS system scope: launchd starts the helper as root so it can read its key, then the
  # helper drops to "nobody". Only the log folder is writable by nobody.
  chown -R root:wheel "$PREFIX"
  chmod 0755 "$PREFIX"
  chown nobody "$PREFIX/logs"; chmod 0750 "$PREFIX/logs"
  [ -d "$PREFIX/certs" ] && { chmod 0700 "$PREFIX/certs" "$PREFIX/certs/ca"; chmod 0600 "$PREFIX/certs/ca/ca.key" "$PREFIX/certs/relay-server.key"; }
fi

# ---- firewall (Linux) ------------------------------------------------------------------
FW_SCRIPT="$PREFIX/firewall.sh"
if [ "$AGV_PLATFORM" = linux ]; then
  TABLE="$(nft_table "$NAME")"
  cat > "$FW_SCRIPT" <<EOF2
#!/bin/sh
# Narrow inbound rule for $NAME: only $CAMERA may reach $LISTEN:$PORT. Run by systemd as root on
# start ("up") and stop ("down"). Uses its own nftables table, so no other rule is touched.
NFT=\$(command -v nft || echo /usr/sbin/nft)
[ "$FIREWALL" = 1 ] || exit 0
[ -x "\$NFT" ] || { echo "nft not found; relying on the source allow list only"; exit 0; }
"\$NFT" delete table inet $TABLE 2>/dev/null
[ "\$1" = up ] || exit 0
"\$NFT" -f - <<'NFT'
table inet $TABLE {
  chain input {
    type filter hook input priority -5; policy accept;
    ip daddr $LISTEN tcp dport $PORT ip saddr != $CAMERA counter drop
  }
}
NFT
EOF2
  chown root:root "$FW_SCRIPT"; chmod 0755 "$FW_SCRIPT"
  # Apply it once now, so a problem shows up here and not as a service that will not start.
  if [ "$FIREWALL" = 1 ]; then
    "$FW_SCRIPT" up >"$WORK/fw.out" 2>&1 || { cat "$WORK/fw.out" >&2; die "could not add the nftables rule (see above). Fix nftables, or re-run with --no-firewall to rely on the source allow list only."; }
    cat "$WORK/fw.out"
  fi
  if [ "$FIREWALL" = 1 ] && command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw allow from "$CAMERA" to "$LISTEN" port "$PORT" proto tcp comment "$NAME" >/dev/null && echo "ufw: allowed $CAMERA -> $LISTEN:$PORT ($NAME)."
  fi
fi

# ---- service ------------------------------------------------------------------------------
if [ "$AGV_PLATFORM" = linux ]; then
  DESC="Allowlisted CONNECT proxy for a camera on an isolated network ($NAME)"
  [ "$TOOL" = relay ] && DESC="Narrow HTTPS relay for camera snapshot uploads from an isolated network ($NAME)"
  cat > "$(systemd_unit "$NAME")" <<EOF2
# Installed by axis-grok-vision isolated-network/unix/install.sh
[Unit]
Description=$DESC
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$SVC_USER
Group=$RUN_GROUP
ExecStartPre=+$FW_SCRIPT up
ExecStart=$PREFIX/$BIN -dir $PREFIX -log-dir $PREFIX/logs
ExecStopPost=+$FW_SCRIPT down
Restart=always
RestartSec=10
UMask=0027
NoNewPrivileges=yes
CapabilityBoundingSet=
AmbientCapabilities=
ProtectSystem=strict
ReadWritePaths=$PREFIX/logs
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
EOF2
  chmod 0644 "$(systemd_unit "$NAME")"
  systemctl daemon-reload
  systemctl enable "$NAME.service" >/dev/null 2>&1
  systemctl restart "$NAME.service"
else
  LABEL="$(launchd_label "$NAME")"
  PLIST="$(launchd_plist "$NAME" "$SCOPE")"
  mkdir -p "$(dirname "$PLIST")"
  xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
  RUNAS=""
  [ "$SCOPE" = system ] && RUNAS="    <string>-run-as</string>
    <string>nobody</string>
"
  cat > "$PLIST" <<EOF2
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$PREFIX/$BIN")</string>
    <string>-dir</string>
    <string>$(xml "$PREFIX")</string>
    <string>-log-dir</string>
    <string>$(xml "$PREFIX/logs")</string>
$RUNAS  </array>
  <key>WorkingDirectory</key>
  <string>$(xml "$PREFIX")</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>Umask</key>
  <integer>23</integer>
  <key>StandardOutPath</key>
  <string>$(xml "$PREFIX/logs/stdout.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml "$PREFIX/logs/stderr.log")</string>
</dict>
</plist>
EOF2
  if [ "$SCOPE" = system ]; then chown root:wheel "$PLIST"; fi
  chmod 0644 "$PLIST"
  if [ "$SCOPE" = system ] && [ "$ALF_ON" = 1 ]; then
    # Register the helper with the macOS application firewall up front (no dialog).
    /usr/libexec/ApplicationFirewall/socketfilterfw --add "$PREFIX/$BIN" >/dev/null 2>&1 || true
    /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp "$PREFIX/$BIN" >/dev/null 2>&1 || true
    echo "macOS firewall: allowed incoming connections for $PREFIX/$BIN."
  fi
  DOMAIN="$(launchd_domain "$SCOPE")"
  launchctl enable "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST" || die "launchctl bootstrap $DOMAIN $PLIST failed."
fi

# ---- check -------------------------------------------------------------------------------
UP=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if is_listening "$LISTEN" "$PORT"; then UP=1; break; fi
  sleep 1
done
LOG="$PREFIX/logs/$TOOL.log"
if [ "$UP" = 1 ]; then
  if [ "$TOOL" = proxy ]; then echo "AgvProxy ($NAME) is listening on $LISTEN:$PORT."; else echo "AgvRelay ($NAME) is listening on $LISTEN:$PORT (TLS)."; fi
else
  echo "Warning: $NAME is not listening on $LISTEN:$PORT yet. Check $LOG and $PREFIX/logs/stderr.log (macOS) or journalctl -u $NAME (Linux)." >&2
fi
echo "Installed in: $PREFIX"
if [ "$TOOL" = proxy ]; then
  echo "Allow list: $(printf '%s' "$TARGETS" | tr '\n' ' ')"
  echo "Allowed source: $CAMERA"
  echo "On the camera, set the HTTP/HTTPS proxy to http://$LISTEN:$PORT (no credentials)."
else
  echo "Upstream: $UPSTREAM"
  echo "On the camera: upload $PREFIX/AGV-Local-CA.crt as a CA certificate, then point the HTTPS snapshot recipients at https://$LISTEN:$PORT/api/ingest/snapshot."
fi
[ "$UP" = 1 ]
