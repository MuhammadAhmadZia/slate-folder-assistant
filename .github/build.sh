#!/bin/sh
# Makes the public page and the download. Used by GitHub after every change.
set -e
out="${1:-_site}"
rm -rf "$out"; mkdir -p "$out/js/checks"
cp -r site/. images docs "$out"/
for f in names nomen engine facts ai config; do cp "extension/$f.js" "$out/js/"; done
cp extension/checks/engine-core.js "$out/js/checks/"; cp extension/list.json extension/rules.json "$out/js/"
here="$PWD"; case "$out" in /*) abs="$out";; *) abs="$here/$out";; esac
(cd extension && zip -qr -X "$abs/Slate-Folder-Assistant.zip" . -x '__pycache__/*')
python3 -c "import json;print(json.dumps({'version': json.load(open('extension/manifest.json'))['version']}))" > "$out/version.json"
