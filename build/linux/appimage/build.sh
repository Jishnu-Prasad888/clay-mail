#!/usr/bin/env bash
# Puts the claymail CLI into the AppImage `wails3 generate appimage` made.
# That tool packs one binary only, but leaves its AppDir and linuxdeploy behind,
# so this adds the CLI and packs again.
#
# usage: build.sh <app name> <build dir> <output dir> <claymail binary>
set -euo pipefail

name=$1
build=$(realpath "$2")
out=$(realpath "$3")
cli=$(realpath "$4")
arch=$(uname -m)

install -m 755 "$cli" "$build/$name-$arch.AppDir/usr/bin/claymail"

cd "$build"
# The libraries are already stripped or can't be (see NO_STRIP in Wails' docs).
export NO_STRIP=1 OUTPUT="$name-$arch.AppImage"
"./linuxdeploy-$arch.AppImage" --appimage-extract-and-run \
  --appdir "$name-$arch.AppDir" --output appimage
mv -f "$OUTPUT" "$out/"
