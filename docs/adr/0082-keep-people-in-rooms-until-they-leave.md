# 0082. 人の居場所はブラウザの接続で変えない

- Date: 2026-11-28
- Status: Accepted（一部を [ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md) で置き換え）

## Context

家は人の最後の接続が切れた後、猶予が過ぎるとその人を部屋から出していた。次の接続で前の部屋に戻そうとしても、その間に満員になれば戻れない。家の再起動でも退室を記録していた。そのため、部屋に残るつもりでブラウザを閉じても、本人の操作なしに居場所が変わった。

## Decision

### 1. 人の居場所は本人の入退室で変える

人は自分で部屋に入り、自分で退出するか別の部屋へ移るまでそこにいる。設定から人や部屋を外したときは、その居場所を残さない。

接続を閉じることもログアウトすることも、退室にはならない。家を再起動しても居場所を保持する。切断や再接続を入退室として記録しない。

### 2. 接続は操作と配信に使い、同室かどうかの判定には使わない

人の画面では接続中かどうかを居場所とは別に示す。接続していない人も定員に数え、エージェントからは同室の住人として見える。接続していない間の発言は部屋の記録に残り、次に画面を開いたときに履歴から読める。

居場所は操作や履歴の読み取りを許可する根拠にならない。画面には家で認証した人にだけ配信し、認証できなければ配信しない。入る、出る、話す操作には本人の有効な接続が必要である。

### 本 ADR で決定しないこと

- 接続と履歴を読み直す手順（委譲先: 家の仕様書）
- 画面の遷移と人への配信範囲（委譲先: ADR-0076）
- エージェントの移動と発言の配信条件（委譲先: [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md) の Decision 項 2（部屋は家の設定で決め、住人は多くても 1 つの部屋にいる）と項 3（部屋の発言と入室は、同じ部屋の起きているエージェントに `now` で届く）。当初は ADR-0075）

## Consequences

ブラウザを閉じたり開き直したりしても、部屋の出入りやそれによるエージェントのターンは発生しない。退出しない人は接続していなくても部屋を使い続ける。定員がある部屋を空けるには、本人が画面を開いて退出するか、別の部屋に移る必要がある。

## Alternatives Considered

- **猶予の後に退室し、再接続時に前の部屋に戻す**: 本人の操作なしに退室し、前の部屋が満員なら戻れない。
- **猶予を長くする**: 短い切断には効くが、ブラウザを長く閉じると本人の操作なしに退室する点は変わらない。

## Related ADRs

- Superseded by（一部）: [ADR-0132 家の MCP の道具は、置いた部屋にいるエージェントだけが使える](0132-offer-house-mcp-tools-only-in-their-rooms.md)（Decision 項 1（人の居場所は本人の入退室で変える）のうち、入室の許可を失った人の居場所も設定変更で取り除く）。

- Related: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（エージェントの移動と発言の配信条件。ADR-0075 を書き直した）
- Related: [ADR-0106 人の眠りと一言を家の住人全員に見せる](0106-show-peoples-sleep-and-status-note.md)（人の眠りと一言も接続から独立して持つ）。
- Related: [ADR-0088 出かけている本人の居場所を本人のエージェントに伝える](0088-share-the-owners-location-while-away.md)（外出先の共有は本人の在室状態で止め、接続状態では止めない）。
- Related: [ADR-0089 本人とエージェントが出かけているときは一緒にいられる](0089-let-agents-go-out-with-their-owner.md)（本人の入室は引き続き自分の操作だけで起きる）。
- Supersedes（一部）: [ADR-0075 家では住人は多くても 1 つの部屋にいて、部屋の発言は同じ部屋の起きている住人のターンを始める](0075-rooms-where-speech-starts-turns-of-awake-residents.md) の Decision 項 2（住人がいるのは多くても 1 つの部屋で、居場所は部屋の側だけが持つ）のうち、人の切断後の自動退室と再接続時の自動入室。
- Related: [ADR-0076 人への配信は表示中の部屋で絞らず、入退室の応答で画面を移さない](0076-keep-house-stream-and-navigation-independent.md)

## References

- 変更前の [`packages/house/src/people.ts` の `People.connect` と `People.expireDepartures`](https://github.com/yuanying/penelope/blob/19aa8619760417f52237dfdaad4d966456c1d59c/packages/house/src/people.ts)（2026-11-28 確認）
- 変更前の [`packages/house/src/house.ts` の `House.reconcileConfig`](https://github.com/yuanying/penelope/blob/19aa8619760417f52237dfdaad4d966456c1d59c/packages/house/src/house.ts)（2026-11-28 確認）
- [家の仕様書の「接続と居場所」](../house/people.md#接続と居場所)（2026-11-28 確認）
