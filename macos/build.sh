#!/bin/bash
# Build one native architecture. Run on macOS 15 or later with Xcode, pwsh and npm.
set -euo pipefail
cd "$(dirname "$0")/.."
arch=$(uname -m)
case "$arch" in
  arm64) node_cpu=arm64; sha=8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d ;;
  x86_64) node_cpu=x64; sha=d1b5e999db158c62fe8f7267a4476b035d8bd93b1a605bac24a3f0dd166e3316 ;;
  *) exit 1 ;;
esac
version=1.2.0
out="$PWD/macos/build"
mkdir -p "$out"
tmp=$(mktemp -d "$out/pack.XXXXXX")
stage="$tmp/volume"
main="$stage/鲸语湾.app"
contents="$main/Contents"
helper="$contents/Library/LoginItems/WhaleHarbor.app"
res="$contents/Resources"
mkdir -p "$contents/MacOS" "$helper/Contents/MacOS" "$res/Runtime" "$res/server" "$res/Web"
info() {
  cat > "$1/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>$2</string>
<key>CFBundleIdentifier</key><string>cn.whalechat.community$3</string>
<key>CFBundleName</key><string>$4</string>
<key>CFBundleDisplayName</key><string>$4</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
<key>CFBundleIconFile</key><string>Whale.icns</string>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>LSUIElement</key><$5/>
<key>NSMicrophoneUsageDescription</key><string>录制聊天语音，试听后由你决定是否发送。</string>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
  plutil -lint "$1/Contents/Info.plist"
}
info "$main" WhaleChat '' 鲸语湾 false
info "$helper" WhaleHarbor .harbor 鲸语湾服务 true
export MACOSX_DEPLOYMENT_TARGET=15.0
swiftc -parse-as-library -swift-version 5 -target "$arch-apple-macosx15.0" macos/Shared/*.swift macos/Harbor/*.swift -o "$helper/Contents/MacOS/WhaleHarbor"
swiftc -parse-as-library -swift-version 5 -target "$arch-apple-macosx15.0" macos/Shared/*.swift macos/Client/*.swift -o "$contents/MacOS/WhaleChat"
mkdir "$tmp/Whale.iconset"
for sz in 16 32 128 256 512; do
  sips -z "$sz" "$sz" public/icon-512.png --out "$tmp/Whale.iconset/icon_${sz}x${sz}.png" >/dev/null
  sips -z "$((sz*2))" "$((sz*2))" public/icon-512.png --out "$tmp/Whale.iconset/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/Whale.iconset" -o "$res/Whale.icns"
file="node-v24.19.0-darwin-$node_cpu"
curl --fail --location --retry 3 "https://nodejs.org/dist/v24.19.0/$file.tar.gz" -o "$tmp/node.tgz"
echo "$sha  $tmp/node.tgz" | shasum -a 256 -c -
tar -xzf "$tmp/node.tgz" -C "$tmp" "$file/bin/node" "$file/LICENSE"
cp "$tmp/$file/bin/node" "$res/Runtime/node"
cp "$tmp/$file/LICENSE" "$res/Runtime/LICENSE"
mkdir -p "$res/macos"
cp LICENSE "$res/"
cp macos/local.mjs "$res/macos/"
for f in server/*.mjs; do
  [[ "$f" == *.test.mjs ]] || cp "$f" "$res/server/"
done
cp server/package*.json "$res/server/"
(cd "$res/server" && npm ci --omit=dev --ignore-scripts --no-fund --no-audit)
cp -R public "$res/public"
cp macos/Web/* "$res/Web/"
cp public/icon-192.png "$res/Web/whale.png"
pwsh -NoProfile -File client-assets/nest/prepare.ps1 -OutputPage "$res/Web/nest.html"
# Preserve the Node executable signature. Sign the two new bundles inside out.
codesign --verify "$res/Runtime/node" || codesign -s - -f "$res/Runtime/node"
codesign -f -s - "$helper"
codesign -f -s - "$main"
codesign --verify --deep --strict "$main"
ln -s /Applications "$stage/Applications"
dmg="$out/WhaleChatCommunity-macOS-$version-beta.1-$arch.dmg"
hdiutil create -quiet -ov -fs HFS+ -volname "WhaleChat-$arch" -srcfolder "$stage" -format UDZO "$dmg"
(cd "$out"; shasum -a 256 "$(basename "$dmg")" > "$arch.sha256")
echo "$dmg"
