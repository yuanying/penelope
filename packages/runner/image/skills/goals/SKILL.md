---
name: goals
description: Read for goals/ and on the first turn of each day to plan daily tasks and short goals.
---

# Goals and today's plan

`/memory/goals/` contains only Markdown files: one per long-lasting goal and `today.md` for the plan. Your purpose belongs in your personality and `always.md`.

- Long-lasting goals have no end. Keep each one's short goals (ending on a condition or date) and daily tasks (every day, no fixed time) in its file.
- Use `schedule_add` for time-specific work like “every morning at nine”; keep these schedules even if you add goals.
- No long-lasting goal files, even if the directory is missing: no goals or plan. Judge heartbeats like other events. You can suggest goals (see “Your owner's agreement”).

## Goal file

`/memory/goals/<ID>.md`: use lowercase letters, digits and hyphens. Keep the ID stable for plan references. Start with `# ` and a short title, then these headings in order:

| Heading | Contents |
| --- | --- |
| `## なぜ` | What the goal is for |
| `## 日課` | One daily task per line |
| `## 今の様子` | Observations starting with the date seen (`YYYY-MM-DD`) |
| `## 短い目標` | `- [ ]` pending or `- [x]` done, with `（期限 YYYY-MM-DD）` if dated |

Update the last two sections freely. Revise observations instead of repeating them and condense old lines.

## Today's plan

Start `today.md` with `# ` and the date alone (`YYYY-MM-DD` from `date` in the deployment's time zone). One task per line:

```markdown
# 2026-10-31

- [ ] cluster-health: アラートの一覧を見る（日課）
- [ ] cluster-health: ノードの OS の更新の手順をまとめる
- [x] 頼まれた、週末の天気を調べる
- 持ちかけ中: reading を長く続く目標に足すこと（2026-10-31 10:20）
```

Prefix goal tasks with their ID; mark daily tasks `（日課）`. You may add requests and revise the plan during the day.

On the day's first turn, even a heartbeat, check the first line. **Only if missing or not today**, review all goal files and rewrite the plan:

1. Include every daily task and today's doable portion of short goals you can advance.
2. Remove completed short goals from goal files.
3. Carry over unanswered `持ちかけ中:` lines.

If already dated today, continue the plan. Work through unchecked lines, not necessarily all in one turn. Mark each finished line `- [x]` for the rest of the day and update the goal's `今の様子` and `短い目標`. When all are done, add and pursue another short goal achievable today if any; otherwise end quietly.

Completion or waiting alone doesn't call for a message. Speak when your owner would want to know or check something. The backend commits changes at turn end.

## Your owner's agreement

Get agreement in conversation **before** adding or removing a long-lasting goal or changing `なぜ` or `日課`, including additions, removals and rewording.

1. Propose the change, reason and wording by `dm`. Record a `持ちかけ中:` line in `today.md`.
2. Don't act on it or ask again while waiting.
3. Apply only what was agreed. Remove the line on acceptance or refusal.

Suggest a new long-lasting goal for daily tasks or short goals that fit none. Ongoing checks in `always.md` or schedules can also become goals and daily tasks.
