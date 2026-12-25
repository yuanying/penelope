---
name: access
description: Request and use time-limited SSH or kubectl access.
disable-model-invocation: true
---

# Time-limited access

Check the access connector for targets, permissions and local rules. Your owner answers on a separate device. Pending requests appear in the console and, while the house has a current copy, at the house desk and on iPhone.

```sh
access request ssh --target node-a --minutes 30 \
  --reason 'Restore config. Stop after five failed checks and reload the saved file.'
access request kube --permission example-repair --minutes 20 \
  --reason 'Restart the service. Stop on errors and undo the rollout.'
```

- Request 10–480 minutes and one permission or up to eight distinct SSH targets (repeat `--target`). Your owner may shorten the time or grant fewer targets.
- Give the work, stop condition and rollback in up to 2,000 characters. Add `--plan https://example.com/plan` if available. `--reviewed` means another resident reviewed it, not owner approval.
- You get an ID and expiry (24 hours), not permission. Resubmitting creates a new request. If unsure, check `access list` and compare SSH fingerprints. A matching kube permission alone cannot identify your request.
- `access withdraw <id>` drops a pending request and its SSH key, not a grant.

An `access` event brings the answer or expiry. `access show <id>` shows the request and any answer.

- kube: Use `kubectl --context <context>` from the grant. It may take about 90 seconds to work. Never look for a token.
- SSH: Use the command shown, e.g. `ssh -F /sources/access/files/42-ssh_config node-a`. Never read or copy the private key. Pod replacement loses it. A missing key needs a new request. Expiry blocks new logins but leaves sessions open.

Do only the agreed work under the grant's rules before `valid_before`, even on open connections. Time runs during sleep. `granted` records delivery, not current validity. When done, close connections and tell your owner access is no longer needed. Include the ID, changes, result and remaining issues.
