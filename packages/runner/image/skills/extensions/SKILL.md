---
name: extensions
description: Add, change, remove or recover Pi extensions in memory.
---

# Pi extensions

Use `/memory/extensions/index.ts` for one extension or `/memory/extensions/extensions/` for multiple `.ts` files or subdirectories with `index.ts`. See the API and examples in `/opt/penelope/runner/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md`.

The runner loads extensions at main session start and applies changes before the next main turn, never mid-turn or for night workers or sub-agents.

If the first turn with a changed set fails or the runner restarts before it finishes, that set stays disabled until a content change triggers a recheck.

If you cannot recover, your owner can move the extension out of `/memory/extensions/` or restore a working version from memory's Git history with `git archive`, then restart the runner if stuck.
