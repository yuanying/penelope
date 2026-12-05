# 0104. 他の出来事で始まるターンにだけ同乗する配送を加える

- Date: 2026-12-04
- Status: Accepted

## Context

backend の通常の一括配送は、まとめる待ち時間が終わると、その一括分だけでもターンを始める。家のリアクションはエージェントに知らせたいが、反応だけでターンを増やしたり、通常の一括配送を遅らせたりしたくない。

## Decision

### 1. 同じ取り込み口に、開始の理由にならない配送を加える

受信元が、別の出来事でターンに入力が渡るときだけ同乗する配送を選べるようにする。backend は他の出来事と同じ口で受けて、同じ待ち行列で管理する。中身は解釈しない。同乗分の受理や再送だけでは、ターンを始めず、割り込ませず、一括配送の待ち時間も伸ばさない。runner には通常の一括配送と同じ形で渡す。通常の一括配送と Slack のリアクションは変えない。

### 2. 通常の入力を優先し、同乗分には上限を置く

起きていて heartbeat が有効なら、ほかの出来事がなくても heartbeat が独立してターンを始める。同乗分がその時刻を延ばすことはない。寝つく間と寝ている間は溜め、起きる出来事か、その後の通常の入力に同乗する。heartbeat が無ければ、別の入力が来るまで待つ。通常の入力を削って同乗分を渡さず、まだ一度も渡していない同乗分には上限を設け、超えたら古いものからターンへの配送を省く。受け取った出来事の記録は残す。

受信元は取り込み口が対応を示したときだけ同乗分を送る。旧版や切り戻しで対応を確認できないときは、通常の一括配送に変えて送らない。

### 本 ADR で決定しないこと

- 封筒の値、対応確認、上限と取り出しの細則（委譲先: References の「配送の指定」）。

## Consequences

- モデルを新たに呼び出さなくても、リアクションを通常の入力に添えられる。専用の待ち行列や、家の中身を読むコードは backend に要らない。
- 次の通常の入力まで遅れ、量が多いときは古い分がモデルへの入力から省かれる。受理されたものは配置の記録を道具で読める。
- 未対応の配置でも通常の出来事は流れるが、同乗分は受け取れない。

## Alternatives Considered

- 通常の一括配送を使う。一括分だけでターンを起こしうるため採らない。
- 家が heartbeat を見張ってリアクションを送る。家に別々の配置のターン開始と待ち行列の状態を知らせる必要があり、既存の取り込み口が持つ判断を二重にする。

## Related ADRs

- Related: [ADR-0107 人の status の変更は人ごとの最新 1 件を同乗で届ける](0107-carry-the-latest-person-status-change.md)（家が保持する人の status の最新の変更も、同乗で届ける）。
- Supersedes（一部）: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md) の Decision「渡す時は受信元の側が出来事ごとに決める」に、同乗だけの配送を加える。
- Related: [ADR-0031 起きている時間に何もない時間が続いたら、backend が heartbeat の出来事を入れる](0031-a-heartbeat-event-after-quiet-minutes-in-awake-hours.md) の Decision 項 1（backend が、何もない時間が続いたら heartbeat の出来事を入れる）。発生条件は変えない。
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md) の Decision 項 3（起きていない間は、出来事を渡さない）。同乗分にも同じ条件を適用する。
- Related: [ADR-0103 自分の発言に付いたリアクションだけをエージェントに届ける](0103-deliver-reactions-to-the-speaking-agent.md)。

## References

- [一括配送の実装](../../packages/backend/src/queue.ts) の `batchEnd`・`releaseBatch`・`hasUnacked` と [heartbeat の実装](../../packages/backend/src/heartbeat.ts) の `Heartbeat`（2026-12-04 確認）。
- 仕様は [配送の指定](../events.md#配送の指定)。
