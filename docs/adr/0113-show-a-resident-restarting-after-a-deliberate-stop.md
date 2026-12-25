# 0113. 意図した停止を家に知らせ、再起動中として見せる

- Date: 2026-12-11
- Status: Accepted

## Context

家は最後の `sync` から 15 秒で住人を未接続とし、人の画面に「つながっていない」と出す（[ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md) の Decision 項 1（家は 1 つのサーバーで、居場所と会話の正を持つ）の「最近の同期が無い住人の写しを、家は今の様子として見せない」）。版上げや設定の反映で配置を入れ替えると、receivers は SIGTERM で止まり、新しい Pod が `sync` するまでしばらくかかる（終了を待つ猶予を長く取る配置では、さらに長い）。その間も「つながっていない」と出るので、見る人には、意図した入れ替えと本当に途切れた場合の区別がつかない。

家と配置の同期は互換を持たない（[ADR-0114](0114-return-house-deliveries-as-one-list-with-kinds.md) の Decision 項 6（家と配置の同期に互換を持たない））。家と全配置は同じ版で動かし、版が混ざるのは反映の間だけである。

## Decision

- receivers の家のプラグインは、停止時に進行中の `sync` を打ち切ってから、`stopping: true` を付けた `sync` を 1 回送る。`status` は最後に送ったもの、`ack` はまだ送っていない分を入れる。応答の届け待ちは渡さない。失敗しても送り直さず、止まるのを遅らせない。
- 家は `stopping: true` の `sync` を、ほかの欄はいつもの `sync` と同じに受ける。そのうえで、その住人をすぐに未接続とし、受けた時刻をメモリーに持つ。次の `sync` で消す。15 分たっても `sync` が無ければ、印を外して「つながっていない」に戻す。
- 人の画面の部屋の住人のエージェントには、`restarting` を必ず返す。印があって未接続の間だけ `true` である。家の Web の画面は「つながっていない」の代わりに「再起動中」と出す。
- `stopping` は任意の欄で、`protocol` は 5（[家の仕様](../house/agents.md)）のまま上げない。ADR-0114 の Decision 項 5（形の版は `protocol` の番号 1 つで表し、この変更で 4 に上げる）が番号を上げるとした、古い家のプラグインが読めなくなる変更に当たらないからである。
- エージェント用の `HouseView`、届け待ち、居場所、SQLite の写しは変えない。

### 本 ADR で決定しないこと

- 出かけている住人と 1 対 1 の欄での表示。いまは部屋の住人にだけ出す。
- iPhone アプリでの表示。
- 待つ時間を配置ごとに変える設定。

## Consequences

- 意図した入れ替えの間、部屋の住人は「再起動中」と出る。戻らなければ 15 分後に「つながっていない」になる。
- 停止の知らせが届かなかった場合（強制終了、ネットワークの断、家が止まっていた場合）は、これまでと同じく「つながっていない」と出る。
- 家を再起動すると印は消える。その間に止まった住人は「つながっていない」と出る。
- 停止の前に受け取って、まだ家に返していなかった `ack` も届く。次の Pod が同じ出来事を受け直すことが減る。
- 反映の間、新しい配置が古い家に `stopping` を送ると、家は知らない欄として `400` で断る。プラグインは 1 行記録して止まり、表示はいままでどおり「つながっていない」になる。

## Alternatives Considered

- **別の操作（`DELETE /v1/agent/sync`）にする**: 本文の無い要求で済むが、家の受け口と gated で許可する要求が 1 つ増える。互換を持たない今は、古い家の `400` を避けるために `sync` と分ける理由が無い。
- **何もしない**: Context のとおり、意図した入れ替えと途切れた場合を見分けられない。

## Related ADRs

- Related: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（Decision 項 1 の「最近の同期が無い住人の写しを、家は今の様子として見せない」と、項 13（家は自分の画面を持つ）。本 ADR は、未接続のうち意図した停止の後のものを画面で分けて見せる。写しを見せない決まりは変えない）
- Related: [ADR-0114 家からエージェントへの届け待ちは種類を付けた 1 本の一覧で返し、家のプラグインは種類の表で受ける](0114-return-house-deliveries-as-one-list-with-kinds.md)（Decision 項 5 の番号を上げる条件と、項 6 の互換を持たないこと）
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（停止の知らせは、入る向きの継ぎ目である家のプラグインから送る。継ぎ目は増やさない）

## References

- `packages/house/src/house.ts` の `agentConnected`・`sync`・`expire`（2026-12-11 確認）。接続は最後の `sync` からの 15 秒で決まり、メモリーだけに持つ。
- `packages/receivers/src/plugins/house.ts` の `start` と `poll`（2026-12-11 確認）。停止時は `poll` を止めるだけで、家には何も送っていなかった。
- `packages/house/src/input.ts` の `syncOf`（2026-12-11 確認）。知らない欄を `400` で断る。
