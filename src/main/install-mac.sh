#!/bin/sh
# The parent passes a verified disk image and its own bundle path.
set -eu
pid=$1
image=$2
dest=$3
while kill -0 "$pid" 2>/dev/null; do sleep 0.3; done
mounted=0
work=''
mnt=''
cleanup() {
  if [ "$mounted" = 1 ]; then
    hdiutil detach "$mnt" -quiet || hdiutil detach "$mnt" -force -quiet || true
  fi
  [ -z "$mnt" ] || rmdir "$mnt" 2>/dev/null || true
  if [ -n "$work" ]; then
    if [ ! -d "$dest" ] && [ -d "$work/previous.app" ]; then
      mv "$work/previous.app" "$dest" || exit 1
    fi
    [ ! -d "$dest" ] || rm -rf "$work"
  fi
}
trap 'cleanup; open "$dest"' EXIT
mnt=$(mktemp -d /tmp/xyz-lanxfer.XXXXXXXX)
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mnt" "$image"
mounted=1
work=$(mktemp -d "$(dirname "$dest")/.xyz-lanxfer.XXXXXXXX")
ditto "$mnt/XYZ LanXfer.app" "$work/new.app"
codesign --verify --deep --strict "$work/new.app"
test "$(plutil -extract CFBundleIdentifier raw "$work/new.app/Contents/Info.plist")" = 'app.lanxfer.desktop'
mv "$dest" "$work/previous.app"
mv "$work/new.app" "$dest"
