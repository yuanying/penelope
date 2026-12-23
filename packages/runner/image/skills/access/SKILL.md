---
name: access
description: Request time-limited SSH access from your owner, read the answer and connect with the granted configuration.
disable-model-invocation: true
---

# Time-limited SSH access

The access connector lists the target names and any local arrangements. Your owner sees requests in the console and answers from a separate device. The console cannot sign a grant. A request is not permission, and there is no automatic notice to your owner when you file one.

```sh
access request ssh --target node-a --minutes 30 \
  --reason 'Restore the previous service configuration. Stop if the health check still fails after five minutes. Roll back by restoring the saved file and reloading the service.' \
  --plan https://example.com/plan
```

- `--target` can be repeated for up to eight distinct targets. The requested duration is 10–480 minutes. Your owner can grant fewer targets or less time.
- The reason (up to 2,000 characters) explains the work, the point at which you would stop, and how to undo the change. A plan link (HTTPS) is optional. `--reviewed` means another resident has reviewed the plan; it does not mean your owner has approved it.
- The command returns a request ID and expiry without waiting. Pending requests expire after 24 hours. Your owner can find the request by ID. If the outcome is unknown, `access list` shows key fingerprints for comparison. Another submission would be a separate request with a different key.

| Command | Result |
| --- | --- |
| `access list` | Pending requests and recent outcomes, with key availability. |
| `access show <id>` | The request, the answer if any, and the SSH command for each granted target. |
| `access withdraw <id>` | Withdraw a pending request and discard its key. This cannot revoke a grant. |

An `access` event brings the answer or expiry. A grant includes the actual targets, `valid_before`, and any rules. The SSH config in its attachments selects the private key, signed certificate, destination and pinned host keys. For example:

```sh
ssh -F /sources/access/files/42-ssh_config node-a
```

The path and target come from that grant. The private key stays in sandbox memory; there is no need to read or copy it. Replacing the Pod loses the key. A grant with a missing key needs a new request.

Permission covers only the agreed work on the granted targets, within the time and rules given. Other work needs separate permission, even if the same connection could do it. The clock runs during sleep. `granted` records delivery, not whether access is still valid or has been revoked. Expiry prevents new logins but does not close an open session.

When the work ends, close the connections and let your owner know the request ID, what changed, the result and any remaining issues. That message is how your owner knows access is no longer needed, including when you stop early.
