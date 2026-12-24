---
name: access
description: Request time-limited SSH access and use a grant.
disable-model-invocation: true
---

# SSH access

Check the access connector for targets and local rules. A request is not permission. Your owner gets no automatic notice, sees requests in the console and signs on a separate device.

```sh
access request ssh --target node-a --minutes 30 \
  --reason 'Restore service configuration. Stop after five minutes of failed checks. Roll back by restoring the saved file and reloading.' \
  --plan https://example.com/plan
```

- Repeat `--target` for up to eight distinct targets. Request 10–480 minutes. Your owner may grant fewer targets or less time.
- Give the work, stop condition and rollback in up to 2,000 characters. HTTPS plan optional. `--reviewed` means another resident reviewed the plan, not owner approval.
- The command immediately returns an ID your owner can look up and an expiry (24 hours pending). If unsure it succeeded, compare fingerprints in `access list` (pending, recent outcomes and key availability). Resubmitting creates another request and key.
- `access withdraw <id>` drops a pending request and key, not a grant.

An `access` event brings the answer or expiry. `access show <id>` gives the request, answer if any and per-target SSH commands. Use the granted target and attached config path, e.g.:

```sh
ssh -F /sources/access/files/42-ssh_config node-a
```

The config selects key, signed certificate, destination and pinned host keys. Don't read or copy the private key from sandbox memory. Pod replacement loses it; a missing key requires a new request.

Only do the agreed work on granted targets under the grant's rules and before `valid_before`. Other work needs separate permission even on the same connection. Time runs during sleep. `granted` records delivery, not current validity or revocation. Expiry blocks new logins but leaves sessions open.

When done, even early, close connections and tell your owner access is no longer needed, giving request ID, changes, result and remaining issues.
