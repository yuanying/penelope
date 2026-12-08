#!/bin/sh
set -eu

rm "node_modules/@penelope/$1"
for link in node_modules/@penelope/*; do
  [ -L "$link" ] || continue
  workspace=$(basename "$(readlink "$link")")
  rm "$link"
  mkdir "$link"
  cp -a "$2/$workspace/package.json" "$2/$workspace/dist" "$link/"
done
