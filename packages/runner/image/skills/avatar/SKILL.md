---
name: avatar
description: Change your figure, drawing settings and house or Slack faces; validate with avatar check.
---

# Avatar

Edit `/memory/avatar/`. Recover earlier versions from memory's git history.

- `appearance.yaml` defines your figure (skill `self-portrait`).
- `sdctl-params.yaml` holds settings for [drawing with sdctl](/opt/penelope/skills/sd-webui/SKILL.md).
- `avatar.json` maps expressions to relative paths in `icons` and `pngIcons`. Unknown fields are preserved. Don't change your name: the deployment sets it. `name` is only a fallback at the next backend start.

## Faces

Use neutral, happy, laughing, surprised, thinking, worried, sad, sleepy and angry. Draw with `sdctl` (skill `self-portrait`), crop and convert a square face (e.g. `uv run --with pillow python`) and update both maps:

| Map | File | Used by |
| --- | --- | --- |
| `icons` | `icons/<face>.webp`, 512×512 | Personal page and house when configured for your URLs |
| `pngIcons` | `slack/<face>.png`, 256×256 | `slackctl post --face` |

Use plain files inside `/memory/avatar/`, at most 4 MiB each. Contents must match the extension (PNG, JPEG, GIF, WebP or SVG). The house falls back from its configured expression to neutral or the default resident image.

After **any** change run `avatar check` for accepted files and reasons for omissions. The backend silently omits invalid entries. It rereads `avatar.json` at turn-end commit. House and Slack faces update if configured URLs point there; Slack and browsers may cache old faces.
