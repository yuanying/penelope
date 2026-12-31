#!/usr/bin/env bash
set -euo pipefail

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
arch=$(docker version --format '{{.Server.Arch}}')
image=ghcr.io/yuanying/penelope-sandbox-base
manifest=$(docker buildx imagetools inspect --raw "$image@${DIGEST:?Set DIGEST to the adopted index}" |
  jq -er --arg arch "$arch" '.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch) | .digest')

build() {
  docker buildx build --target sandbox --platform "linux/$arch" --no-cache --provenance=false \
    --build-arg "VERSION=$1" --output "type=oci,dest=$dir/$1,tar=false" "${@:2}" .
}
build previous
build current --load --tag penelope-sandbox:update-check
docker buildx imagetools inspect --raw "$image@$manifest" | node .github/scripts/sandbox-base-layers.mjs "$dir" "$arch"

docker run --rm -i --network none --user 1000 --entrypoint /opt/penelope/drawer-venv/bin/python \
  -v "$PWD/assets/avatars/penelope/icons/neutral.webp:/portrait.webp:ro" \
  penelope-sandbox:update-check -IB - < .github/scripts/sandbox-base-render.py
