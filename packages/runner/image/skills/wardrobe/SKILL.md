---
name: wardrobe
description: Listing clothes, changing outfits, and managing poses for your avatar.
---

# Clothes and poses

Run `wardrobe list` to see your clothes. The line marked `*` is what you wear now. `wardrobe wear <id>`
puts on another outfit. The house can show the outfit's name and record the change even without a picture.

- `wardrobe add --name <name> --prompt <tags> [--id <id>] [--wear]` adds clothes. Use one line of tags with the colors.
- `wardrobe remove <id>` removes clothes you are not wearing.
- `wardrobe pose list` shows your poses. `wardrobe pose add --name <name> --prompt <tags>` adds a pose. Use
  `wardrobe --help` for the options, including poses you can name in the camera. `wardrobe pose remove <id>` removes a pose.
- `wardrobe check` reports invalid entries in the working files. The backend writes and commits changes requested through the CLI.

To see how an outfit or pose draws, use `sdctl` with the `self-portrait` skill.
