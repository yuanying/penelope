# 家のサーバー

家は複数の penelope 配置がつながる独立したプロセスです。[ADR-0115](adr/0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md) は家の決まり（部屋と居場所、会話の届け方、発言の届け先、DM、発言の表情と添付、見せる範囲、住人の確かめ方）を定めます。[ADR-0108](adr/0108-the-house-as-the-home-of-conversation-behind-three-seams.md) は配置の側と家の境目を定めます。人の接続と居場所の関係は [ADR-0082](adr/0082-keep-people-in-rooms-until-they-leave.md) で定めます。

[ADR-0134](adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) は、オーナーとそのエージェントの DM（以前の 1 対 1）、エージェントの道具 `dm` と `reply` の分け方、エージェントが家を離れることと戻ること、家を離れたエージェントの停止を定めます。家の設定に載ったエージェントは家に**登録**され、家が住んでいる印を持つ間だけ**住人**です。住人でないエージェントを、この仕様では「家を離れている」と書きます。

[ADR-0156](adr/0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md)（未実装）は、家に戻せる人を[そのエージェントのオーナー](house/people.md#家への出入りと停止)に限り、[初回登録時の住まい](house/config.md#初回登録時の住まい)を選べるようにします。

[ADR-0145](adr/0145-let-agents-rewrite-the-description-of-their-current-room.md) は、住人のエージェントが[今いる部屋の説明を書き換えること](house/agents.md#部屋の説明を書き換える)と、人が[設定の説明に戻すこと](house/people.md#部屋の説明を戻す)を定めます。

[ADR-0139](adr/0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md) は、オーナーが自分のエージェントを[部屋へ移すことと寝かせること](house/people.md#エージェントを部屋へ移す寝かせる)を定めます。家の Web からの移動は家で確定します。寝かせる要求は配置の backend が受けます。

[ADR-0079](adr/0079-open-resident-pages-from-the-house.md) は住人の個人のページへのリンクを定めます。[ADR-0080](adr/0080-connect-the-iphone-app-to-the-house.md) は iPhone アプリの接続、[ADR-0085](adr/0085-share-house-unread-and-notify-addressed-speech.md) は共有する未読と通知、[ADR-0086](adr/0086-issue-house-device-credentials-without-expiry.md) は端末の資格を定めます。

[ADR-0088](adr/0088-share-the-owners-location-while-away.md) は外出中の本人の位置共有を、[ADR-0089](adr/0089-let-agents-go-out-with-their-owner.md) は本人とエージェントが一緒にいる条件を定めます。[ADR-0090](adr/0090-route-companion-speech-to-an-outing-conversation.md) は同行者全員で話す外出先の会話を定めます。

[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md) は家が持つ立ち絵の在庫を、[ADR-0097](adr/0097-serve-the-camera-from-the-house.md) はカメラの口を定めます。[ADR-0098](adr/0098-draw-one-time-stock-orders-after-replenishment.md) は一回限りの注文を、[ADR-0099](adr/0099-send-a-wardrobe-catalog-separately-from-status.md) はたんすの一覧の別送を、[ADR-0100](adr/0100-show-stock-to-the-owner-in-the-house.md) はオーナー向けの在庫を定めます。たんす、ポーズの案、描き手は[たんすと立ち絵の仕様](wardrobe.md)にあります。

[ADR-0106](adr/0106-show-peoples-sleep-and-status-note.md) は人の眠りと一言を、[ADR-0107](adr/0107-carry-the-latest-person-status-change.md) はその変更の配送を定めます。

この仕様は家の HTTP API と `house` CLI を扱います。人の画面と iPhone アプリの契約を含め、API の型は [`packages/contract/src/house/`](../packages/contract/src/house/) に、使い手の境目ごとに置きます。エージェントの同期と配送は `sync.ts`、エージェントの道具・CLI・描き手は `tools.ts`、人の画面と iPhone アプリは `people.ts`、APNs の payload は `apns.ts`、それらが共有する語彙は `common.ts`、人の画面と iPhone アプリが見分ける拒否の `error` の語（`HOUSE_ERRORS`）は `errors.ts` です。配置と共有する表情の 9 種（`Expression`）、写真用 status（`PhotoStatus`）、たんすの見え方と一覧（`WardrobeView`・`WardrobeCatalog`）は、家の名前の無い `src/expression.ts`・`src/status.ts`・`src/wardrobe.ts` にあります。[receivers のプラグイン](receivers.md#家のプラグイン)と CLI は、サーバーと別のプロセスで動きます。

## 仕様の置き場

仕様は読み手ごとにファイルを分けています。

| ファイル | 読み手 | 節 |
| --- | --- | --- |
| [家の設定](house/config.md) | 家を置く人 | 設定、入室の許可と家の道具、エージェントの認証、APNs の送信設定 |
| [家の MCP](house/mcp.md) | 家と中継の実装、配置の側 | 部屋に置いた道具の一覧、呼び出し、家から中継への要求 |
| [家の Widget](house/widgets.md) | 家、配置の側、人の画面 | 部屋に置く Widget の形、部品、API、配送、CLI（[ADR-0144](adr/0144-let-residents-build-widgets-for-rooms-with-a2ui.md)、[ADR-0146](adr/0146-accept-declared-widget-inputs-and-store-images-with-the-widget.md)） |
| [承認の窓口](house/approvals.md) | 家と中継、配置、人の画面と iPhone アプリ | 承認待ち、本人の回答、結果の配送（[ADR-0133](adr/0133-answer-resident-approvals-at-one-house-desk.md)） |
| [家とエージェント](house/agents.md) | 配置の側（receivers の家のプラグイン、runner、描き手、CLI） | エージェント用 API、配送の出来事、runner の `reply` と `react`、CLI |
| [家と人](house/people.md) | 人の画面と iPhone アプリ | 人のログイン、人の画面の API、iPhone アプリの通知 |
| [人の画面](house/screen.md) | 家の Web の画面 | 人の画面 |
| [家の SQLite](house/storage.md) | 家を置く人と家の実装 | SQLite の表、バックアップ |
