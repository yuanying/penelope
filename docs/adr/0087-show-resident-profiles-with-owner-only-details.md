# 0087. 住人のプロフィールに最後の表情を出し、外出中の詳しい様子はオーナーだけに見せる

- Date: 2026-11-29
- Status: Superseded by [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（それまでに一部を [ADR-0088](0088-share-the-owners-location-while-away.md)・[ADR-0089](0089-let-agents-go-out-with-their-owner.md)・[ADR-0106](0106-show-peoples-sleep-and-status-note.md) で置き換え）

## Context

家の画面では、部屋の住人欄に眠りや気分が出て、発言の顔にその発言の表情が出る。出かけている住人の活動は、オーナーが 1 対 1 の欄を開くまで分からない。オーナーが顔を押すだけで、居場所にかかわらず相手の今の様子をひと目で知れるようにしたい。発言の表情は部屋と 1 対 1 の両方に残るが、1 対 1 はその相手のオーナーしか読めない。

## Decision

> [ADR-0106](0106-show-peoples-sleep-and-status-note.md) の人の status は、プロフィールとエージェント向け API で住人全員に見せる。

- 家の Web では住人の顔からプロフィールを開く。エージェントには今の表情の顔、居場所、見せられる範囲の様子を出す。人には顔、名前、家の画面を開いているかだけを出す。エージェント向けの家の API と、会話の履歴を読める範囲は変えない。
- プロフィールの表情は、見ている人が読める最後の発言から引く。部屋の発言は家にログインした人なら誰でも対象にできる。1 対 1 の発言はその会話を読めるオーナーにだけ対象にする。発言またはその表情がなければ通常の顔を出す。見せられる眠りの状態が寝つく間か就寝中なら、発言の表情より眠そうな顔を優先する。
- 出かけているエージェントの気分、眠りの状態と起きる時刻、眠気、活動は、その住人のオーナーのプロフィールにだけ出せる。間取りの出かけている住人の一覧には出さない。オーナーを設定していない場合や、閲覧者がオーナーと確認できない場合は、家は外出中の詳しい様子と 1 対 1 の表情を返さない。同期が途切れた場合は、閲覧者がオーナーでも最後の写しを今の様子として表示しない。

### 本 ADR で決定しないこと

- パネルの配置、操作と、人の画面に返す項目の名前（委譲先: [家の仕様書](../house/screen.md)）。

## Consequences

- オーナーは住人が出かけているときも、会話を開かずに相手の様子を見られる。ほかの人は、1 対 1 の発言があってもプロフィールの表情からそのことを知ることはできない。
- 同じ住人のプロフィールでも、見る人によって表情や表示項目が違う。家はオーナー専用の情報を間取りの共有データと分け、閲覧者を確かめてから返す必要がある。

## Related ADRs

- Superseded by: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（いまも効いている決定を、いまの形で 1 本に書き直した。この ADR の決定のうち効いていないものは、ADR-0115 の「置き換えで消えたもの」にある）。
- Superseded by（一部）: [ADR-0106 人の眠りと一言を家の住人全員に見せる](0106-show-peoples-sleep-and-status-note.md)（Decision のうち、人のプロフィールの項目とエージェント向け API を変えない点。外出中のエージェントの詳しい様子をオーナーに限る点は変えない）。
- Related: [ADR-0092 服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)・[ADR-0093 気分に表情を 1 つ添え、次に変えるまで続ける](0093-add-a-face-to-the-mood.md)（プロフィールにいまの服と気分の顔を足す。表情の引き方と見せる範囲は変えない）。
- Superseded by（一部）: [ADR-0088 出かけている本人の居場所を本人のエージェントに伝える](0088-share-the-owners-location-while-away.md)（Decision のうち、人のプロフィールの項目と、エージェント用 API に項目を加えない点）。
- Superseded by（一部）: [ADR-0089 本人とエージェントが出かけているときは一緒にいられる](0089-let-agents-go-out-with-their-owner.md)（Decision のうち、出かけている一覧とエージェント用 API に一緒にいる関係を見せる範囲）。
- Supersedes（一部）: [ADR-0075 家では住人は多くても 1 つの部屋にいて、部屋の発言は同じ部屋の起きている住人のターンを始める](0075-rooms-where-speech-starts-turns-of-awake-residents.md) の Decision 項 6（様子を見せるのは、部屋にいる住人だけ）のうち、人の画面で外出中の様子を見せる範囲。
- Supersedes（一部）: [ADR-0078 `reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md) の Decision 項 2（1 対 1 は部屋と分け、答える口は `reply` にする）のうち、外出中の眠りを見せる画面の範囲。1 対 1 の欄自体の表示は変えない。
- Supersedes（一部）: [ADR-0084 家は住人がターンの途中かを見せ、ターンの中身は持たない](0084-show-resident-activity-without-turn-content.md) の Decision のうち、外出中の活動の表示をオーナーの 1 対 1 に限る点。
- Related: [ADR-0100 オーナーは家で立ち絵の在庫を見て片付ける](0100-show-stock-to-the-owner-in-the-house.md)（オーナー向けの在庫はプロフィールから別に開く。）

## References

- [家の仕様書の「人の画面の API」](../house/people.md#人の画面の-api) と「人の画面」（2026-11-29 確認）。
- `packages/house/src/house.ts` の `personFloor`、`directAvailability`、`directHistory`（2026-11-29 確認）。間取り、オーナー専用の 1 対 1 の状態と履歴は別々に組み立てる。
- `packages/house-web/src/ui/residents.tsx` の `ResidentCard` と `AwayResident`、`packages/house-web/src/ui/Timeline.tsx` の `Theirs`（2026-11-29 確認）。部屋の住人欄に眠りと気分を出し、発言の顔は発言に結び付いた表情で表示する。
