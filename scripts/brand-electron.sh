#!/bin/sh
# Dev only: make the macOS menu bar and Dock show "Mempengy Work" instead of "Electron".
[ "$(uname)" = Darwin ] || exit 0
APP="node_modules/electron/dist/Electron.app"
[ -d "$APP" ] || exit 0
P="$APP/Contents/Info.plist"
for k in CFBundleName CFBundleDisplayName; do
  /usr/libexec/PlistBuddy -c "Set :$k 'Mempengy Work'" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$k string 'Mempengy Work'" "$P"
done
T=$(mktemp -d)/icon.iconset; mkdir -p "$T"
for s in 16 32 128 256 512; do
  sips -z $s $s resources/icon.png --out "$T/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) resources/icon.png --out "$T/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$T" -o "$APP/Contents/Resources/electron.icns"
touch "$APP"
