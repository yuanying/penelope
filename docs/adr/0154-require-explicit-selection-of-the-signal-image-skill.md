# 0154. image の skill `signal` は配置が名前を挙げたときだけ一覧に載せる

- Date: 2026-12-29
- Status: Accepted

## Context

sandbox の image には、Signal での返信方法を書いた skill `signal` が入っている。配置が image の skill を選んでいないと、runner はその一式をシステムプロンプトの一覧の対象にする。このため、Signal のプラグインを使わない配置にも、Signal で返信する前にこの skill を読むよう促す説明が載る。

## Decision

image の skill を、既定で一覧の対象にするものと、配置が名前を挙げたときだけ対象にするものに分ける。`signal` は後者とし、ほかの skill の既定は変えない。

配置が名前を列挙した場合は、従来どおり挙げたものだけを対象にする。空の設定なら 1 つも対象にしない。

対象はシステムプロンプトに載せる image の skill に限る。オーナーと記憶の skill は絞らず、image のファイルも取り除かない。

### 本 ADR で決定しないこと

- 配置が名前を指定する形式（委譲先: Pod の形の仕様「volume」）
- Signal の送受信の設定（委譲先: receivers の仕様「Signal のプラグイン」）

## Consequences

- Signal を使わない配置は、ほかの skill を一つずつ指定せずに `signal` の説明を一覧から外せる。
- Signal を使う配置は、プラグインを有効にするだけでは説明が載らない。`signal` と一緒に、`goals` など載せたい image の skill をすべて挙げる必要がある。

## Related ADRs

- Supersedes（一部）: [ADR-0042 配置が一覧に載せる image の skill を選ぶ](0042-select-image-skills-per-deployment.md) の Decision 項 1（配置は、一覧に載せる image の skill の名前を列挙する）のうち、未設定ならすべてを対象にする点。
- Related: [ADR-0040 Signal は receivers のプラグインが signal-cli の JSON-RPC で受け、送り口は Sentinel から Unix socket で届ける](0040-signal-through-signal-cli-in-a-receivers-plugin-with-a-send-socket.md)

## References

- [変更前の runner の `openSession` 内の `refreshSkillPaths`](https://github.com/yuanying/penelope/blob/f54ed63591ee22fc7bf2a3aa192b860d8957d4de/packages/runner/src/pi.ts)（2026-12-29 確認）
- [Dockerfile の `sandbox` target](../../Dockerfile) と [Signal の skill の `description`](../../packages/runner/image/skills/signal/SKILL.md)（2026-12-29 確認）
- [Pod の形の仕様「volume」](../pod.md#volume) と [receivers の仕様「Signal のプラグイン」](../receivers.md#signal-のプラグイン)（2026-12-29 確認）
