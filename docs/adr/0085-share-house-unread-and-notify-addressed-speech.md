# 0085. 家は未読を共有し、1 対 1 と本人宛ての発言を知らせる

- Date: 2026-11-29
- Status: Accepted（一部を [ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md)・[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) で置き換え）

## Context

家の Web は、自分がいる部屋の既読位置と閉じている 1 対 1 の未読数をタブの中にだけ持つ。別のタブや iPhone から同じ会話を開いても、その位置を共有できない。部屋の会話と 1 対 1 の履歴を持つ家が、どこまで読んだかを覚えれば、記録と既読を同じ場所で扱える。

住人は部屋で互いに話し、出かけている間は設定されたオーナーと 1 対 1 で話す。本人と同じ部屋の発言でも、すべて知らせると住人どうしの会話で通知が鳴りすぎる。一方、別の部屋にいても、本人宛ての発言には気づけるようにしたい。

## Decision

### 1. 既読は家が会話ごとに持つ

> [ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md) は既読を持つ会話に外出先を加える。

家は、人ごとに部屋と 1 対 1 の会話のどこまで読んだかを保存する。Web とアプリは読んだ位置を家に伝え、家が数えた未読を表示する。自分の発言や部屋の出入りは未読に数えない。既読の共有を始める前の発言は未読に数えない。その後に加わった人や会話の既読も、加わる前の発言を未読に数えない位置から始める。会話を読むだけで居場所は変わらない。活動の記録の「見た」は会話の既読と別に扱う。

### 2. 本人に向けた発言を通知する

> [ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md) は外出先でのエージェントの発言を通知対象に加える。部屋と 1 対 1 の通知の条件は変えない。

家が APNs で知らせるのは、出かけている住人から本人への 1 対 1 と、どの部屋でも宛先 `to` に本人が入った発言に限る。発言者本人には知らせない。本人がいる部屋でも、本人を宛先に含まない発言では鳴らさない。住人が使う家のスキルには、部屋から本人に知らせたいときは `to` に本人を入れると書く。これは通知先の決まりであり、部屋の聞き手は変えない。

アイコンのバッジは、通知対象の発言のうち未読のものを家が数える。宛先なしの部屋の発言は、会話の未読には数えてもバッジには数えない。本人がその会話を前面に表示している有効な接続があれば、1 対 1 でも部屋でもバッジだけを更新し、発言の通知は鳴らさない。アプリは受信した通知の回数でバッジを増減させない。

守る対象は会話の内容、既読、通知登録である。会話と既読には本人の権限でのみアクセスできる。別の人の接続を根拠に本人の通知を抑えない。有効な宛先や鍵を確認できないときは送らず、会話の内容を平文で APNs へ送らない。

### 本 ADR で決定しないこと

- 既読の位置の指定、件数の返し方、前面表示の伝え方、APNs の形式と通知から会話を開く条件（委譲先: 家の仕様書「会話の既読」「前面に表示している会話」「APNs の中身」）。
- 端末の資格の期限と失効（委譲先: ADR-0086）。

## Consequences

- 各画面は実際に読めた位置を伝え、家が永続化する。PC で開いた会話の既読が進めば、iPhone を開いていなくても未読とバッジが減り、ほかに通知対象の未読がなければバッジは消える。
- 本人への呼びかけは同室でなくても知らせられる。宛先を入れ忘れた部屋の発言は通知されないが、履歴からは読める。本人が別の画面でその会話を前面に表示している間は、iPhone に音や本文の通知は出ない。

## Related ADRs

- Superseded by（一部）: [ADR-0134 オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)（Decision 項 2（本人に向けた発言を通知する）のうち、出かけている住人からの 1 対 1 に限ること。エージェントが送った DM は、居場所によらず通知の対象にする）。
- Related: [ADR-0102 家のリアクションは発言に付け、会話の行を増やさない](0102-keep-reactions-on-house-speech.md)（リアクションは未読・バッジと人への通知の対象に加えない）。
- Superseded by（一部）: [ADR-0090 一緒に出かけている本人とエージェントは外出先の会話で話す](0090-route-companion-speech-to-an-outing-conversation.md)（Decision 項 1（既読は家が会話ごとに持つ）の会話の範囲と、項 2（本人に向けた発言を通知する）の発言の範囲）。
- Related: [ADR-0080 iPhone アプリは家に接続し、家から通知する](0080-connect-the-iphone-app-to-the-house.md) の Decision 項 2（家がアプリを認証し、通知する）を補う。委ねられていた通知先の会話をここで決める。
- Related: [ADR-0086 家のアプリ用の資格は期限を付けず、端末ごとに失効させる](0086-issue-house-device-credentials-without-expiry.md)（通知登録に結び付く端末の資格）。
- Related: [ADR-0065 iPhone へは各 backend が本文を暗号化して APNs で知らせる](0065-encrypted-reply-notifications-over-apns.md) は ADR-0080 で置き換え済み。本文を端末で復号する方式は家に引き継ぐ。
- Related: [ADR-0082 人の居場所はブラウザの接続で変えない](0082-keep-people-in-rooms-until-they-leave.md) の Decision 項 1（人の居場所は本人の入退室で変える）は変えない。
- Related: [ADR-0066 一覧は配置ごとの要約の流れを読み、未読は backend が持つ](0066-agent-summary-stream-and-shared-unread.md) は ADR-0080 で置き換え済み。既読を Web とアプリで共有する考えを家に引き継ぎ、配置ごとの要約は引き継がない。
- Related: [ADR-0078 `reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md) の Decision 項 1（家が発言時の居場所で届け先を決める）と項 2（1 対 1 は部屋と分け、答える口は `reply` にする）の部屋と 1 対 1 の扱い。同行中に話す先は [ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md) が決める。

## References

- [家の Web のセッション](../../packages/house-web/src/model/session.ts) の `unread`、`Session.see` と `Snapshot.directUnread`（2026-11-29 確認）。
- [家の仕様書](../house.md) の「話す」「会話の既読」「前面に表示している会話」「APNs の中身」と、[住人の家のスキル](../../packages/runner/image/skills/house/SKILL.md) の「House events and replies」（2026-11-29 確認）。
- [配置ごとの会話を廃止する前の UI 向け API の仕様書](https://github.com/yuanying/penelope/blob/8838b016fc8c95a1840c91b1276ee0c3c26abe28/docs/ui-api.md) の「iPhone のログインと端末の失効」「会話の既読」「APNs の中身」（2026-11-29 確認）。
