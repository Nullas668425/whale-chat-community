#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="$PWD/macos/build"
root=$(mktemp -d)
root=$(cd "$root" && pwd -P)
mount="$root/volume"
mkdir -p "$mount" "$root/community"
arch=$(uname -m)
hdiutil attach -quiet -readonly -nobrowse -mountpoint "$mount" "$out/"*-"$arch".dmg
app="$root/鲸语湾.app"
ditto "$mount/鲸语湾.app" "$app"
hdiutil detach "$mount"
codesign --verify --deep --strict "$app"
res="$app/Contents/Resources"
for exe in "$app/Contents/MacOS/WhaleChat" "$app/Contents/Library/LoginItems/WhaleHarbor.app/Contents/MacOS/WhaleHarbor" "$res/Runtime/node"; do
  lipo "$exe" -verify_arch "$arch"
  test -x "$exe"
done
test -s "$res/Web/nest.html"
test -s "$res/public/landing.js" && test -s "$res/public/landing.css"
if find "$app" \( -name '.env' -o -name '*.sqlite*' -o -name '*.p8' -o -name '*.p12' -o -name 'HANDOVER.md' \) | grep .; then exit 1; fi
export WHALE_CHECK_ROOT="$root/community"
cd "$WHALE_CHECK_ROOT"
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
touch start.request
"$app/Contents/Library/LoginItems/WhaleHarbor.app/Contents/MacOS/WhaleHarbor" &
helper=$!
trap 'kill "$helper" 2>/dev/null || true' EXIT
for i in {1..90}; do
  if test -s ready.json; then break; fi
  if test -s failure; then cat failure;exit 1;fi
  sleep 0.5
done
test -s ready.json
export WHALE_TEST_ORIGIN=http://127.0.0.1:3210
curl -fsS "$WHALE_TEST_ORIGIN/api/status" | grep bootstrapRequired
curl -fsS "$WHALE_TEST_ORIGIN/landing.css" >/dev/null
"$app/Contents/MacOS/WhaleChat" --check &
client=$!
for i in {1..120}; do
  if ! kill -0 "$client" 2>/dev/null; then break;fi
  sleep 0.5
done
if kill -0 "$client" 2>/dev/null; then kill "$client"; echo "Client verification timed out"; exit 1; fi
wait "$client"
test -f client.ok && cp client.png "$out/$arch.png"
curl -fsS "$WHALE_TEST_ORIGIN/api/status" > /dev/null
echo "DMG copy, bundled Node, service, native window and client connection verified on $arch" > "$out/report-$arch.txt"
