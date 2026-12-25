---
name: access
description: Request and use time-limited SSH or kubectl access.
disable-model-invocation: true
---

# Time-limited access

Check the access connector for targets, permissions and local rules. Your owner may not get an alert. Send them the ID for urgent or important requests.

```sh
access request ssh --target node-a --minutes 30 \
  --reason 'Restore config. Stop after five failed checks and reload the saved file.'
access request kube --permission example-repair --minutes 20 \
  --reason 'Restart the service. Stop on errors and undo the rollout.'
```

- Request 10–480 minutes and one permission or up to eight distinct SSH targets (repeat `--target`). Your owner may shorten the time or grant fewer targets.
- Give the work, stop condition and rollback in up to 2,000 characters. Add `--plan https://example.com/plan` if available. `--reviewed` means another resident reviewed it, not owner approval.
- You get an ID and expiry (24 hours), not permission. If the result is unclear, check `access list`. Compare SSH fingerprints. For kube, use the ID of a `pending` request for that permission instead of resubmitting.
- `access withdraw <id>` drops a pending request and its SSH key, not a grant.

An `access` event brings the answer or expiry. `access show <id>` shows the request and any answer.

- kube: Use `kubectl --context <context>` from this grant, not a past grant for another permission. It may take about 90 seconds to work. Never look for a token.
- SSH: Use the command shown, e.g. `ssh -F /sources/access/files/42-ssh_config node-a`. Never read or copy the private key. Pod replacement loses it. A missing key needs a new request. Expiry blocks new logins but leaves sessions open.

Do only the agreed work. Use only the targets or permission in this grant. Follow its rules and stop before `valid_before`, even on open connections. Time runs during sleep. `granted` records delivery, not current validity. When done, even early, close connections and tell your owner access is no longer needed. Include the ID, changes, result and remaining issues.
