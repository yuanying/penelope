# 0157. 一括配送の二つの待ち時間をバッチごとに一度ずつ独立に選ぶ

- Date: 2026-12-31
- Status: Accepted（未実装）

## Context

Slack の同じ投稿を複数のエージェントが `batch`（まとめて後で渡す配送）で受け取る。backend は投稿が途切れるのを待ち、投稿が続いても最初の受信から一定時間で待ちを打ち切る。どちらの待ち時間も固定なので、同じ設定で同じ流れを受けたエージェントには、どちらの期限が来てもほぼ同時に投稿が渡る。同じ投稿への一斉反応を減らしたい。

## Decision

ADR-0013 の Decision 項 3（渡す時は受信元の側が出来事ごとに決める）のうち、`batch` の待ち時間を乱数で選ばないという決定だけを置き換える。受信元が配送の種類を決める点は変えない。backend は受信元や `stream` をまたいで一つのバッチにまとめ、受信元ごとの事情を知らずに待ち時間を選ぶ。

- 配置は、最後の受信からの待ち時間（QUIET）と最初の受信からの上限（MAX）に別々の揺らぎを指定できる。幅を省くか 0 にした側は従来どおり固定する。
- backend はエージェントごと、バッチごとに、QUIET と MAX を独立に一度ずつ選ぶ。それぞれ基準の前後に指定した幅を取り、両端を含む範囲の整数秒を同じ確率で選ぶ。待ち時間が正にならない設定は認めない。
- 新しい `batch` が加わると QUIET の起点だけが動く。先に来る期限で待ちを終える。同じ設定なら、ポーリング、再起動、配送の再試行で待ち時間を選び直さない。
- `now` の初回配送や起床で待ちを切り上げること、眠りの間は渡さないこと、`carry` が待ちを始めも延ばしもしないことは変えない。何もない時間に入れる heartbeat の待ち時間とは別に選ぶ。

### 本 ADR で決定しないこと

- 設定の名前、抽選の再現方法、設定変更時の扱いは backend の仕様書、配送の細則は出来事の仕様書に委ねる。基準と幅の値は配置ごとに決める。

## Consequences

一つの投稿への反応も、投稿が続いた後の反応も、同じ時刻に集中しにくくなる。一方で、基準より早く渡す回も遅く渡す回もある。同じ秒数を選ぶことも、同じ `now` で待ちが終わることもあり、反応が重ならない保証はない。

## Alternatives Considered

- QUIET だけをばらすと、投稿が続いて MAX で待ちを終える時刻はそろったままになる。
- ポーリングのたびに選び直すと、短い待ち時間を引く機会が増える。次に確かめるために決めた期限と、実際に渡すかを判断する期限も食い違う。

## Related ADRs

- Supersedes（一部）: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md) の Decision 項 3（渡す時は受信元の側が出来事ごとに決める）の、待ち時間を乱数で選ばない点。
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)
- Related: [ADR-0104 他の出来事で始まるターンにだけ同乗する配送を加える](0104-carry-events-with-other-turn-input.md)
- Related: [ADR-0126 heartbeat の待ち時間に揺らぎを持たせ、何もない時間ごとに一度だけ決める](0126-choose-the-heartbeat-wait-once-per-quiet-period.md)

## References

- [Slack の受信プラグイン](../../packages/receivers/src/plugins/slack/workspace.ts) の `Workspace.fromMessage`（2026-12-31 確認）
- [待ち行列](../../packages/backend/src/queue.ts) の `Queue.batchEnd`・`Queue.nextWakeAt`・`Queue.releaseBatch`・`Queue.take`、[眠り](../../packages/backend/src/sleep.ts) の `Sleep.advanceWake`（2026-12-31 確認）
- [設定](../../packages/backend/src/config.ts) の `loadConfig` と [heartbeat](../../packages/backend/src/heartbeat.ts) の `Heartbeat.tick`（2026-12-31 確認）
- [backend の仕様「一括配送の待ち時間」](../backend.md#一括配送の待ち時間)、[出来事の仕様「いつ渡すか」](../events.md#いつ渡すか)（2026-12-31 確認）
