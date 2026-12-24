---
name: self-portrait
description: Draw yourself with sdctl from appearance.yaml and your outfit.
---

# Drawing yourself

Read `sd-webui` before drawing and the model's prompt skill if listed (e.g. `anima-prompt`, `moss-prompt` or `illustrious-prompt`). `SDCTL_PARAMS` defaults to `/memory/avatar/sdctl-params.yaml` unless overridden. Check with `echo $SDCTL_PARAMS` or select it with `--params`.

Read `/memory/avatar/appearance.yaml` (skill `avatar` to edit and check it). If absent, you have no fixed figure: describe the person for the scene.

1. Copy `body` **verbatim** to the start of every prompt, preserving order. For a LoRA, `<lora:name:weight>` comes first; `lora` names the LoRA to check for.
2. Append the requested outfit tags, otherwise use the `*` line in `wardrobe list` (skill `wardrobe`). No current outfit means no default tags. Add the scene last. In `examples`, each `title` labels a prompt of `body` + `outfit` + `scene`.
3. Before drawing, verify every word of `lora` and `keep` is present, even after changing clothes or writing the scene in prose.
4. Use `read` on the picture. If any `keep` feature (hair color, eyes, etc.) is missing, check for incomplete `body` or conflicting scene words, correct and redraw.
