#!/bin/bash
# Removes an AgvProxy or AgvRelay instance installed by install.sh (macOS or Linux).
#
#   sudo ./uninstall.sh proxy                  # stop and remove the service and firewall rule
#   sudo ./uninstall.sh proxy --remove-files   # also delete the install folder
#   sudo ./uninstall.sh relay --remove-files   # also deletes the generated CA and server keys
#
# Use the same --name, --prefix and --scope you installed with. Only things this kit
# created are removed: the folder must contain the installer's .agv-install marker.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"

usage() { echo "Usage: uninstall.sh proxy|relay [--name NAME] [--prefix DIR] [--scope system|user] [--remove-files] [--keep-user]"; }
[ $# -ge 1 ] || { usage; exit 2; }
TOOL="$1"; shift
case "$TOOL" in proxy|relay) ;; -h|--help) usage; exit 0 ;; *) usage; exit 2 ;; esac
NAME="" PREFIX="" SCOPE=system REMOVE=0 KEEP_USER=0
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="${2:-}"; shift 2 ;;
    --prefix) PREFIX="${2:-}"; shift 2 ;;
    --scope) SCOPE="${2:-}"; shift 2 ;;
    --remove-files) REMOVE=1; shift ;;
    --keep-user) KEEP_USER=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done
[ -n "$NAME" ] || NAME="agv$TOOL"
is_name "$NAME" || die "bad --name."
case "$SCOPE" in system|user) ;; *) die "--scope must be system or user." ;; esac
if [ "$SCOPE" = system ]; then [ "$(id -u)" -eq 0 ] || die "run it with sudo:  sudo $0 $TOOL ..."; fi
[ -n "$PREFIX" ] || PREFIX="$(default_prefix "$NAME" "$SCOPE")"

if [ "$AGV_PLATFORM" = linux ]; then
  UNIT="$(systemd_unit "$NAME")"
  SVC_USER=""
  if [ -f "$UNIT" ]; then
    grep -q 'install.sh' "$UNIT" || die "$UNIT was not written by this kit; not touching it."
    SVC_USER="$(sed -n 's/^User=//p' "$UNIT")"
    systemctl disable --now "$NAME.service" >/dev/null 2>&1 || true
    rm -f "$UNIT"
    systemctl daemon-reload || true
    systemctl reset-failed "$NAME.service" >/dev/null 2>&1 || true
    echo "Removed service $NAME."
  else
    echo "No service $NAME found."
  fi
  # Firewall: our own nftables table, and the ufw rule if one was added.
  NFT="$(command -v nft || echo /usr/sbin/nft)"
  if [ -x "$NFT" ]; then "$NFT" delete table inet "$(nft_table "$NAME")" 2>/dev/null && echo "Removed nftables table $(nft_table "$NAME")." || true; fi
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    while :; do
      n="$(ufw status numbered 2>/dev/null | grep -F "# $NAME" | head -n1 | sed -n 's/^\[ *\([0-9]*\)\].*/\1/p')"
      [ -n "$n" ] || break
      ufw --force delete "$n" >/dev/null && echo "Removed ufw rule for $NAME."
    done
  fi
else
  LABEL="$(launchd_label "$NAME")"
  PLIST="$(launchd_plist "$NAME" "$SCOPE")"
  launchctl bootout "$(launchd_domain "$SCOPE")/$LABEL" 2>/dev/null || true
  if [ -f "$PLIST" ]; then rm -f "$PLIST"; echo "Removed $PLIST."; else echo "No $PLIST found."; fi
  if [ "$SCOPE" = system ] && [ -x /usr/libexec/ApplicationFirewall/socketfilterfw ] && [ -x "$PREFIX/agv$TOOL" ]; then
    /usr/libexec/ApplicationFirewall/socketfilterfw --remove "$PREFIX/agv$TOOL" >/dev/null 2>&1 || true
  fi
fi

# Make sure the process from this folder is gone (never other programs with a similar name).
for _ in 1 2 3 4 5; do
  pgrep -f "^$PREFIX/agv$TOOL( |\$)" >/dev/null 2>&1 || break
  sleep 1
done
pkill -f "^$PREFIX/agv$TOOL( |\$)" 2>/dev/null || true

if [ "$REMOVE" = 1 ]; then
  if [ -d "$PREFIX" ]; then
    [ -f "$PREFIX/.agv-install" ] && grep -qx "tool=$TOOL" "$PREFIX/.agv-install" \
      || die "$PREFIX has no matching .agv-install marker; not deleting it."
    rm -rf "$PREFIX"
    echo "Deleted $PREFIX."
    PARENT="$(dirname "$PREFIX")"
    rmdir "$PARENT" 2>/dev/null || true   # only if empty
  fi
  if [ "$AGV_PLATFORM" = linux ] && [ -n "${SVC_USER:-}" ] && [ "$KEEP_USER" = 0 ] && [ "$SVC_USER" = agvhelper ]; then
    if ! grep -lqs "^User=$SVC_USER\$" /etc/systemd/system/*.service; then
      userdel "$SVC_USER" 2>/dev/null && echo "Removed service account $SVC_USER." || true
    fi
  fi
fi
