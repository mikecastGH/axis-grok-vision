#!/bin/bash
# Smoke test for the macOS / Linux (Raspberry Pi) helpers.
#
# Installs AgvProxy and AgvRelay side by side in a throwaway folder, bound to 127.0.0.1 on
# test ports (13128 and 18443) with test-only service names, checks them, then removes
# everything it created. It never touches another AgvProxy/AgvRelay install. It needs
# outbound internet access for example.com and example.org, and curl and openssl.
#
#   Linux / Raspberry Pi:   sudo ./smoke-test.sh
#   macOS, no sudo:         ./smoke-test.sh --scope user
#   macOS, boot-time setup: sudo ./smoke-test.sh
#
# Options: --proxy-port N, --relay-port N, --upstream URL (an https .../api/ingest/snapshot URL
# to forward the test upload to; default https://example.com/api/ingest/snapshot), --keep
# (leave the test install running), --bin-dir DIR / --go PATH / --fetch-go / --no-firewall
# (passed to install.sh).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"

SCOPE=system PROXY_PORT=13128 RELAY_PORT=18443 KEEP=0
UPSTREAM=https://example.com/api/ingest/snapshot
ALLOWED=example.com:443 DENIED=example.org:443
BUILD_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --scope) SCOPE="$2"; shift 2 ;;
    --proxy-port) PROXY_PORT="$2"; shift 2 ;;
    --relay-port) RELAY_PORT="$2"; shift 2 ;;
    --upstream) UPSTREAM="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --bin-dir|--go) BUILD_ARGS+=("$1" "$2"); shift 2 ;;
    --fetch-go|--no-firewall) BUILD_ARGS+=("$1"); shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
case "$SCOPE" in system|user) ;; *) die "--scope must be system or user." ;; esac
if [ "$SCOPE" = system ]; then [ "$(id -u)" -eq 0 ] || die "run it with sudo (or on macOS use --scope user)."; fi
for c in curl openssl; do command -v "$c" >/dev/null 2>&1 || die "$c is required."; done

PNAME=agvsmoke-proxy RNAME=agvsmoke-relay
if [ "$AGV_PLATFORM" = macos ] && [ "$SCOPE" = user ]; then ROOT="$HOME/Library/Application Support/AGV-smoke-test"
elif [ "$AGV_PLATFORM" = macos ]; then ROOT=/usr/local/agv-smoke-test
else ROOT=/opt/agv-smoke-test; fi
PDIR="$ROOT/proxy" RDIR="$ROOT/relay"
PROXY="http://127.0.0.1:$PROXY_PORT"
RELAY="https://127.0.0.1:$RELAY_PORT"
SNAP=/api/ingest/snapshot
CA="$RDIR/AGV-Local-CA.crt"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/agv-smoke.XXXXXX")"
PASS=0 FAIL=0
BUILD_ARGS_STR=""
[ ${#BUILD_ARGS[@]} -gt 0 ] && BUILD_ARGS_STR="set"

result() { # ok name detail
  if [ "$1" = 0 ]; then PASS=$((PASS + 1)); echo "[PASS] $2${3:+  ($3)}"
  else FAIL=$((FAIL + 1)); echo "[FAIL] $2${3:+  ($3)}"; fi
}
check() { # name detail command...
  local name="$1" detail="$2"; shift 2
  if "$@" >/dev/null 2>&1; then result 0 "$name" "$detail"; else result 1 "$name" "$detail"; fi
}
# HTTP status the proxy gave to a CONNECT, via curl (000 if none).
connect_status() { curl -s -o /dev/null -m 15 -p -x "$PROXY" -w '%{http_connect}' "https://$1/" 2>/dev/null || true; }
relay() { curl -s -m 20 --cacert "$CA" "$@" 2>/dev/null; }

echo "Test folder: $ROOT   proxy 127.0.0.1:$PROXY_PORT   relay 127.0.0.1:$RELAY_PORT   scope: $SCOPE ($AGV_PLATFORM)"
for p in "$PROXY_PORT" "$RELAY_PORT"; do
  [ -z "$(listen_addrs "$p")" ] || die "port $p is already in use. Pass a different --proxy-port / --relay-port."
done
[ ! -e "$ROOT" ] || die "$ROOT already exists (left over from an earlier --keep run?). Run: $HERE/uninstall.sh proxy --name $PNAME --prefix $PDIR --scope $SCOPE --remove-files (and the same for relay)."

COMMON=(--listen 127.0.0.1 --camera 127.0.0.1 --scope "$SCOPE")
[ -n "$BUILD_ARGS_STR" ] && COMMON+=("${BUILD_ARGS[@]}")

# ---- install --------------------------------------------------------------------------------
"$HERE/install.sh" proxy "${COMMON[@]}" --port "$PROXY_PORT" --name "$PNAME" --prefix "$PDIR" \
  --allow "localhost:$RELAY_PORT,$ALLOWED" >"$TMP/proxy-install.log" 2>&1
result $? "AgvProxy installer runs without error" "$(tail -n 1 "$TMP/proxy-install.log")"
# Reuse the proxy binary for speed if we just built it is not possible (different tool), so pass build args again.
"$HERE/install.sh" relay "${COMMON[@]}" --port "$RELAY_PORT" --name "$RNAME" --prefix "$RDIR" \
  --upstream "$UPSTREAM" >"$TMP/relay-install.log" 2>&1
result $? "AgvRelay installer runs without error" "$(grep -m1 'fingerprint' "$TMP/relay-install.log" | cut -c1-60)..."

# ---- service checks -------------------------------------------------------------------------
svc_running() { # name
  if [ "$AGV_PLATFORM" = linux ]; then
    systemctl is-active --quiet "$1.service" && systemctl is-enabled --quiet "$1.service"
  else
    launchctl print "$(launchd_domain "$SCOPE")/$(launchd_label "$1")" 2>/dev/null | grep -q 'state = running' \
      && grep -q '<key>RunAtLoad</key>' "$(launchd_plist "$1" "$SCOPE")"
  fi
}
proc_user() { # name prefix bin
  local pid=""
  if [ "$AGV_PLATFORM" = linux ]; then
    pid="$(systemctl show -p MainPID --value "$1.service" 2>/dev/null)"
  else
    pid="$(launchctl print "$(launchd_domain "$SCOPE")/$(launchd_label "$1")" 2>/dev/null | awk '$1=="pid"{print $3; exit}')"
  fi
  [ -n "$pid" ] && [ "$pid" != 0 ] || pid="$(pgrep -f "^$2/$3( |\$)" | head -n1)"
  [ -n "$pid" ] && ps -o user= -p "$pid" | tr -d ' '
}
for kind in proxy relay; do
  # (no word splitting: the macOS user-scope folder has a space in "Application Support")
  if [ "$kind" = proxy ]; then name="$PNAME" dir="$PDIR" port="$PROXY_PORT" bin=agvproxy
  else name="$RNAME" dir="$RDIR" port="$RELAY_PORT" bin=agvrelay; fi
  if [ "$AGV_PLATFORM" = linux ]; then what="systemd unit enabled at boot and active"
  elif [ "$SCOPE" = user ]; then what="LaunchAgent loaded with RunAtLoad and running"
  else what="LaunchDaemon loaded with RunAtLoad and running"; fi
  check "$kind: $what" "$name" svc_running "$name"
  addrs="$(listen_addrs "$port" | tr '\n' ' ')"
  [ "$addrs" = "127.0.0.1:$port " ]; result $? "$kind: listening only on 127.0.0.1:$port" "$addrs"
  u="$(proc_user "$name" "$dir" "$bin")"
  if [ "$SCOPE" = user ]; then want="$(id -un)"; elif [ "$AGV_PLATFORM" = macos ]; then want=nobody; else want=agvhelper; fi
  [ "$u" = "$want" ]; result $? "$kind: runs as $want, not root" "process user: ${u:-none}"
  if [ "$AGV_PLATFORM" = linux ]; then
    t="$(nft_table "$name")"
    if [ -n "$BUILD_ARGS_STR" ] && printf '%s\n' "${BUILD_ARGS[@]}" | grep -qx -- --no-firewall; then
      result 0 "$kind: firewall table check skipped (--no-firewall)" ""
    elif command -v nft >/dev/null 2>&1 || [ -x /usr/sbin/nft ]; then
      rule="$( (nft list table inet "$t" || /usr/sbin/nft list table inet "$t") 2>/dev/null | grep 'dport' | sed 's/^[[:space:]]*//')"
      echo "$rule" | grep -q "ip daddr 127.0.0.1 tcp dport $port ip saddr != 127.0.0.1 .*drop"
      result $? "$kind: firewall table is narrow (this address and port, camera address only)" "$rule"
    else
      result 0 "$kind: firewall table check skipped (nft not installed)" ""
    fi
  fi
done

# ---- proxy behavior ---------------------------------------------------------------------
st="$(connect_status "$ALLOWED")"
[ "$st" = 200 ]; result $? "proxy: CONNECT to allow-listed $ALLOWED succeeds" "CONNECT -> $st"
st="$(connect_status "$DENIED")"
[ "$st" = 403 ]; result $? "proxy: CONNECT to $DENIED (not listed) is refused" "CONNECT -> $st"
st="$(connect_status "${ALLOWED%:*}:8443")"
[ "$st" = 403 ]; result $? "proxy: CONNECT to the right host on a wrong port is refused" "CONNECT ${ALLOWED%:*}:8443 -> $st"
st="$(curl -s -o /dev/null -m 15 -x "$PROXY" -w '%{http_code}' "http://${ALLOWED%:*}/" 2>/dev/null)"
[ "$st" = 405 ]; result $? "proxy: a plain (non-CONNECT) request is refused" "GET -> $st"
st="$(connect_status "localhost:$RELAY_PORT")"
[ "$st" = 403 ]; result $? "proxy: an allow-listed name that resolves to a loopback or private address is refused (no tunnel into the local network)" "CONNECT localhost:$RELAY_PORT -> $st"
v="$(curl -s -o /dev/null -m 20 -p -x "$PROXY" -w '%{http_code} verify=%{ssl_verify_result}' "https://${ALLOWED%:*}/" 2>/dev/null)"
case "$v" in 200\ verify=0|30?\ verify=0) r=0 ;; *) r=1 ;; esac
result $r "proxy: a real TLS handshake with $ALLOWED completes through the tunnel" "$v"

# ---- relay behavior ---------------------------------------------------------------------
chain="$(openssl s_client -connect "127.0.0.1:$RELAY_PORT" -CAfile "$CA" -verify_return_error </dev/null 2>/dev/null)"
subj="$(printf '%s\n' "$chain" | openssl x509 -noout -subject 2>/dev/null)"
iss="$(printf '%s\n' "$chain" | openssl x509 -noout -issuer 2>/dev/null)"
echo "$chain" | grep -q 'Verify return code: 0' && echo "$subj" | grep -q '127.0.0.1' && echo "$iss" | grep -q 'AGV Local CA'
result $? "relay: certificate chain is the generated AGV Local CA and matches 127.0.0.1" "$subj / $iss"
curl -s -o /dev/null -m 10 "$RELAY$SNAP" 2>/dev/null; rc=$?
[ "$rc" = 60 ] || [ "$rc" = 35 ]; result $? "relay: without the CA, a normal TLS client refuses the certificate" "curl exit $rc"
hdr="$(relay -i -X POST -H 'Content-Type: image/jpeg' --data-binary abc "$RELAY$SNAP?kind=snap&device=front-cam")"
echo "$hdr" | head -n1 | grep -q ' 401' && echo "$hdr" | grep -qi '^WWW-Authenticate: Basic'
result $? "relay: POST without credentials gets 401 with a Basic challenge" "$(echo "$hdr" | head -n1 | tr -d '\r')"
st="$(relay -o /dev/null -w '%{http_code}' "$RELAY$SNAP")"
[ "$st" = 405 ]; result $? "relay: GET is refused with 405" "GET -> $st"
st="$(relay -o /dev/null -w '%{http_code}' -X POST -u ingest:throwaway-test-value --data-binary abc "$RELAY/api/events")"
[ "$st" = 404 ]; result $? "relay: POST to any other path is refused with 404" "POST /api/events -> $st"
st="$(relay -o /dev/null -w '%{http_code}' -X POST -u ingest:throwaway-test-value -H 'Content-Type: image/jpeg' -H 'Expect: 100-continue' --data-binary abc "$RELAY$SNAP?kind=snap&device=front-cam")"
sleep 1
grep -q 'reason=forwarded' "$RDIR/logs/relay.log" 2>/dev/null && [ "$st" != 000 ] && [ "$st" != 502 ]
result $? "relay: an authenticated POST is forwarded upstream (relay does not answer 401 itself)" "upstream answered $st"

# ---- trust store, CA export, key permissions --------------------------------------------
if [ "$AGV_PLATFORM" = linux ]; then
  ! grep -rqs 'AGV Local CA' /etc/ssl/certs /usr/local/share/ca-certificates
else
  ! security find-certificate -c 'AGV Local CA' /Library/Keychains/System.keychain >/dev/null 2>&1 \
    && ! security find-certificate -c 'AGV Local CA' >/dev/null 2>&1
fi
result $? "installers did not add an AGV certificate to the system trust store or keychain" ""
fp="$(openssl x509 -in "$CA" -noout -fingerprint -sha256 2>/dev/null | sed 's/.*=//')"
grep -q "fingerprint: $fp" "$TMP/relay-install.log" && [ -n "$fp" ]
result $? "CA public certificate and SHA-256 fingerprint are available for the camera" "${fp:0:23}..."
perm() { if [ "$AGV_PLATFORM" = macos ]; then stat -f '%Lp %Su' "$1"; else stat -c '%a %U' "$1"; fi; }
k1="$(perm "$RDIR/certs/ca/ca.key")" k2="$(perm "$RDIR/certs/relay-server.key")"
if [ "$SCOPE" = user ]; then
  [ "${k1%% *}" = 600 ] && [ "${k2%% *}" = 600 ] && [ "$(perm "$RDIR" | cut -d' ' -f1)" = 700 ]
  result $? "private keys are readable only by you (keys 600, folder 700)" "ca.key $k1, relay-server.key $k2"
elif [ "$AGV_PLATFORM" = macos ]; then
  [ "$k1" = "600 root" ] && [ "$k2" = "600 root" ]
  result $? "private keys are readable by root only" "ca.key $k1, relay-server.key $k2"
else
  [ "$k1" = "600 root" ] && [ "$k2" = "640 root" ] && ! su -s /bin/sh nobody -c "cat '$RDIR/certs/relay-server.key' '$RDIR/certs/ca/ca.key'" >/dev/null 2>&1
  result $? "private keys are not readable by ordinary users (CA key root only, server key root + service account)" "ca.key $k1, relay-server.key $k2"
fi
grep -q 'START listen=127.0.0.1' "$PDIR/logs/proxy.log" && grep -q 'target-not-allowlisted' "$PDIR/logs/proxy.log" && grep -q 'reason=no-credentials' "$RDIR/logs/relay.log"
result $? "logs record each connection with a decision and reason" ""
! grep -q 'throwaway-test-value\|aW5nZXN0OnRocm93YXdheS10ZXN0LXZhbHVl' "$RDIR/logs/relay.log" "$PDIR/logs/proxy.log"
result $? "credentials never appear in the logs" ""

# ---- uninstall ------------------------------------------------------------------------------
if [ "$KEEP" = 0 ]; then
  "$HERE/uninstall.sh" proxy --name "$PNAME" --prefix "$PDIR" --scope "$SCOPE" --remove-files >"$TMP/un1.log" 2>&1
  "$HERE/uninstall.sh" relay --name "$RNAME" --prefix "$RDIR" --scope "$SCOPE" --remove-files >"$TMP/un2.log" 2>&1
  left=""
  for n in "$PNAME" "$RNAME"; do
    if [ "$AGV_PLATFORM" = linux ]; then
      [ -e "$(systemd_unit "$n")" ] && left="$left unit:$n"
      (nft list table inet "$(nft_table "$n")" || /usr/sbin/nft list table inet "$(nft_table "$n")") >/dev/null 2>&1 && left="$left nft:$n"
    else
      [ -e "$(launchd_plist "$n" "$SCOPE")" ] && left="$left plist:$n"
      launchctl print "$(launchd_domain "$SCOPE")/$(launchd_label "$n")" >/dev/null 2>&1 && left="$left launchd:$n"
    fi
  done
  pgrep -f "^$ROOT/" >/dev/null 2>&1 && left="$left process"
  for p in "$PROXY_PORT" "$RELAY_PORT"; do [ -n "$(listen_addrs "$p")" ] && left="$left listener:$p"; done
  rmdir "$ROOT" 2>/dev/null
  [ -e "$ROOT" ] && left="$left folder"
  [ -z "$left" ]; result $? "uninstall: services, firewall rules, processes, listeners and folders are gone" "${left:-nothing left}"
else
  echo "Left installed (--keep). Remove with uninstall.sh ... --remove-files for $PNAME and $RNAME."
fi
rm -rf "$TMP"
echo
echo "$PASS passed, $FAIL failed."
[ "$FAIL" = 0 ]
