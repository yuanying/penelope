#!/usr/bin/env bash
set -euo pipefail

image=ghcr.io/yuanying/penelope-sandbox-base
if [[ ! ${DIGEST:-} =~ ^sha256:[0-9a-f]{64}$ || ! ${REVISION:-} =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Set DIGEST to the published index digest and REVISION to the full main commit SHA.' >&2
  exit 1
fi
inputs=$(node .github/scripts/sandbox-base.mjs)
index=$(docker buildx imagetools inspect --raw "$image@$DIGEST")
for arch in amd64 arm64; do
  manifest=$(jq -er --arg arch "$arch" '
    [.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch)]
    | if length == 1 then .[0].digest else error("expected one linux/" + $arch + " manifest") end
  ' <<< "$index")
  echo "linux/$arch: $manifest"
  docker pull --platform "linux/$arch" "$image@$manifest"
  docker image inspect "$image@$manifest" | jq -e --arg arch "$arch" --arg revision "$REVISION" --arg inputs "$inputs" '
    .[0] | .Os == "linux" and .Architecture == $arch and (.Config.Labels |
      .["org.opencontainers.image.source"] == "https://github.com/yuanying/penelope" and
      .["org.opencontainers.image.revision"] == $revision and
      .["io.github.yuanying.penelope.sandbox-base-inputs"] == $inputs)
  '
done
