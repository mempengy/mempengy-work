#!/bin/sh
# Dev only: make the macOS menu bar and Dock show the app's name and icon instead of Electron's. Both come from
# apps/desktop/electron-builder.yml, which a test keeps in step with the theme.
[ "$(uname)" = Darwin ] || exit 0
APP="node_modules/electron/dist/Electron.app"
[ -d "$APP" ] || exit 0
P="$APP/Contents/Info.plist"
NAME=$(sed -n 's/^productName: //p' apps/desktop/electron-builder.yml)
ICON=$(sed -n 's/^  icon: //p' apps/desktop/electron-builder.yml | head -1)
for k in CFBundleName CFBundleDisplayName; do
  /usr/libexec/PlistBuddy -c "Set :$k '$NAME'" "$P" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :$k string '$NAME'" "$P"
done
T=$(mktemp -d)/icon.iconset; mkdir -p "$T"
for s in 16 32 128 256 512; do
  sips -z $s $s "$ICON" --out "$T/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$ICON" --out "$T/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$T" -o "$APP/Contents/Resources/electron.icns"
touch "$APP"
