# 0126. heartbeat の待ち時間に揺らぎを持たせ、何もない時間ごとに一度だけ決める

- Date: 2026-12-13
- Status: Accepted

## Context

本体が起きている間に何もない時間が続くと、backend が heartbeat の出来事を入れる。そのターンが終わると、また同じ長さだけ待つ。毎回きっかり同じ間隔で動くのは機械的に見える。同じ待ち時間を設定した複数のエージェントが同じ頃にターンを終えると、次の heartbeat も同じ頃に入る。

## Decision

ADR-0031 の Decision 項 1（backend が、何もない時間が続いたら heartbeat の出来事を入れる）の「決めた時間」に、配置で揺らぎを加えられるようにする。待ち時間以外の条件は変えない。

- 基準を N 分、揺らぎの幅を前後 J 分とする。backend は N−J 分から N+J 分までの整数の分を、両端を含めて同じ確率で選ぶ。
- 本体のターンが終わるたびに、その回の待ち時間を一度だけ選ぶ。まだターンが無ければ backend の起動時に選び、そこから数える。heartbeat を入れる条件を確かめるたびには選び直さない。
- J は 0 以上の整数とし、待ち時間が必ず正になるように J が N 以上の設定は断る。J を省くか 0 にすれば従来どおり N 分だけ待つ。
- J を指定するには分単位の N が要る。テスト用の秒指定は短い固定の待ち時間で配送を確かめるためのものなので、揺らぎと併用せず、秒単位の揺らぎも設けない。

### 本 ADR で決定しないこと

- 設定の名前と出来事の書式は、それぞれ backend の仕様書と出来事の仕様書に委ねる。N と J の値は配置ごとに決める。

## Consequences

- 選ぶ待ち時間の平均は N 分のままで、複数のエージェントの heartbeat が同じ周期にそろいにくくなる。
- 揺らぎを使うと、最後のターンの終わりと設定だけからは次の heartbeat の時刻が分からない。出来事には、その回に選んだ待ち時間を載せる。

## Alternatives Considered

- 条件を確かめるたびに待ち時間を選び直すと、短い待ち時間を引く機会が何度もある。長い待ち時間を引いても次の確認で短くなるので、実際に入る時刻が早い側に偏る。

## Related ADRs

- Related: [ADR-0031 起きている時間に何もない時間が続いたら、backend が heartbeat の出来事を入れる](0031-a-heartbeat-event-after-quiet-minutes-in-awake-hours.md)

## References

- [`Heartbeat.tick` と `Heartbeat.start`](../../packages/backend/src/heartbeat.ts)、[`Conversation.stateOf`](../../packages/backend/src/conversation.ts)（2026-12-13 確認）
- [backend の仕様書「heartbeat」](../backend.md#heartbeat)、[出来事の仕様書「heartbeat の出来事」](../events.md#heartbeat-の出来事)（2026-12-13 確認）
- [端から端までの確かめ「Pod とのずれ」](../../e2e/README.md#pod-とのずれ) の `PENELOPE_HEARTBEAT_SECONDS`（2026-12-13 確認）
