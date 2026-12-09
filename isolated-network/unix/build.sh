#!/bin/bash
# Cross-compiles AgvProxy and AgvRelay for macOS and Linux on any machine with Go, so a
# Raspberry Pi (or a Mac) without Go can install with:  install.sh ... --bin-dir bin/linux-arm64
#
#   ./build.sh                 # all four targets into bin/<os>-<arch>/
#   ./build.sh linux/arm64     # just one
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
GO="${GO:-go}"
TARGETS="${*:-darwin/arm64 darwin/amd64 linux/arm64 linux/amd64}"
for t in $TARGETS; do
  os="${t%/*}" arch="${t#*/}"
  out="$HERE/bin/$os-$arch"
  mkdir -p "$out"
  for b in agvproxy agvrelay; do
    ( cd "$HERE" && env CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" GOTOOLCHAIN=local GOPROXY=off \
        "$GO" build -trimpath -ldflags "-s -w" -o "$out/$b" "./$b" )
  done
  echo "built $out"
done
