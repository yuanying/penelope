---
name: sd-webui
description: Read before drawing with sdctl on Stable Diffusion WebUI.
disable-model-invocation: true
---

# Drawing with sdctl

Check the `sd-webui` connector for availability and location. Use the installed `sdctl` with `SDCTL_URL` only, not localhost:7860 or curl. The Sentinel replaces the `SDCTL_TOKEN` stand-in en route. See `sdctl --help`, `sd-generate` if listed and `self-portrait` for your figure.

- Keep shared settings intact: `sdctl models set` (`POST /sdapi/v1/options`) affects everyone. Choose per picture with `--model`.
- Share the GPU: draw a few at a time without raising `--batch-size`.
- `-o` selects format by extension (`.jpg` JPEG, `.png` PNG). A down WebUI returns 502 or 504.
- Pass paths in `images` to `reply` (current room or outing) or `dm` (owner only). For Slack use `slackctl post --image`.
