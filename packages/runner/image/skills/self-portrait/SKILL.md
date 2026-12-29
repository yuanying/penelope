---
name: self-portrait
description: Draw pictures that include you with sdctl from appearance.yaml and your outfit.
---

# Drawing yourself

Read `/opt/penelope/skills/sd-webui/SKILL.md` before drawing and the model's prompt skill if listed (e.g. `anima-prompt`, `moss-prompt` or `illustrious-prompt`). Check the default with `echo $SDCTL_PARAMS` or select `--params /memory/avatar/sdctl-params.yaml` explicitly.

Read `/memory/avatar/appearance.yaml` (skill `avatar` to edit and check it). If absent, you have no fixed figure: describe the person for the scene.

1. Copy `body` **verbatim** to the start of every prompt. For a LoRA, `body` itself starts with `<lora:name:weight>`. Do not prepend a second copy.
2. Append the requested outfit tags, otherwise use the tags on the `*` line in `wardrobe list` (skill `wardrobe`). No current outfit means no default tags. Add the scene last. Each prompt in `examples` is `body` + `outfit` + `scene`.
3. Before drawing, verify every word of `lora` and `keep` is present, even after changing clothes or writing the scene in prose.
4. Use `read` on the picture. If any `keep` feature (hair color, eyes, etc.) is missing, check for incomplete `body` or conflicting scene words, correct and redraw.
