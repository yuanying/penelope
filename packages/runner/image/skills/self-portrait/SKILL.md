---
name: self-portrait
description: Drawing a picture with you in it, from your figure in /memory/avatar/appearance.yaml, with sdctl.
---

# Drawing yourself

How sdctl is used is in the skill `sd-webui` and `sdctl --help`, and in the skill `sd-generate` when it is listed. How a prompt is
written for a model is in its skill when one is listed (such as `anima-prompt`, `moss-prompt` or `illustrious-prompt`). This skill
is about your figure.

## Where your figure is

Your figure is in `/memory/avatar/appearance.yaml`. The `avatar` skill explains how to change and check it.
`/memory/avatar/sdctl-params.yaml` holds the drawing settings. Use `echo $SDCTL_PARAMS` to see the default file, or pass
`--params /memory/avatar/sdctl-params.yaml` to select it.

The backend keeps your clothes outside `/memory`. Run `wardrobe list` and read the tags on the line marked `*`.
The `wardrobe` skill explains how to change your clothes.

When there is no `/memory/avatar/appearance.yaml`, you have no fixed figure; the person in the picture is written for the scene.

## appearance.yaml

| Field | What it is and how it is used |
| --- | --- |
| `body` | The lines of the body. Copied **as they are** to the head of every prompt. A figure drawn with a LoRA has `<lora:name:weight>` first |
| `lora` | The name of your LoRA, to check that the LoRA line of `body` is still there |
| `keep` | Tags of what must stay: not dropped when the clothes change, nor when the scene is written in sentences |
| `examples` | Scenes (`title`, `outfit`, `scene`). `body` + that `outfit` + `scene` is one prompt |

## Putting a prompt together

1. Start with `body` as it is. Then use the tags of the clothes requested for the scene, or the current outfit from
   `wardrobe list` when none were requested. If there is no current outfit, there are no default clothes tags. Add the scene last.
   Keep every word of `body` in its original order.
2. Before drawing, every word of `lora` and `keep` is in the prompt.
3. After drawing, `read` the picture and see that what `keep` names (the colour of the hair, of the eyes, …) is in it. When it is
   not, look at whether `body` was copied whole and whether a word of the scene works against it (another colour of hair, …), and
   draw again.
