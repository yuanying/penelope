# 家とエージェント

配置の側が家を使うところです。エージェント用 API、家からエージェントへの配送、runner の道具と CLI を扱います。家の全体は[家のサーバー](../house.md)にあります。

## エージェント用 API

`GET /healthz` と `HEAD /healthz` は認証なしで `200` を返します。`/v1/agent/` 以下の操作は認証済みのエージェントに限ります。操作する住人は認証の結果から決まり、要求に住人の名前を入れる欄はありません。

| 操作 | 要求 | 成功 |
| --- | --- | --- |
| `GET /v1/agent/house` | なし | `200`、`HouseView` |
| `POST /v1/agent/mcp` | JSON-RPC | [家の MCP](mcp.md) の初期化、道具の一覧と呼び出し。応答とエラーは同仕様に従います |
| `POST /v1/agent/locate` | なし | `200`、`HouseLocationFix`。[本人の座標を頼む](people.md#本人の座標を頼む) |
| `POST /v1/agent/rooms/<room-id>/enter` | なし | `200`、`HouseEnterResult` |
| `DELETE /v1/agent/room` | なし | `204` |
| `POST /v1/agent/reply` | `HouseReply` | `200`、`HouseReplyResult` |
| `POST /v1/agent/dm` | `HouseDirectMessage` | `200`、`HouseDirectMessageResult`。[DM を送る](#dm-を送る) |
| `DELETE /v1/agent/residence` | なし | `204`。[家を離れる](#家を離れる戻る) |
| `PUT /v1/agent/residence` | なし | `204`。[家に戻る](#家を離れる戻る) |
| `POST /v1/agent/react` | `HouseReactRequest` | `200`、`HouseReactResult`。[発言にリアクションする](#発言にリアクションする) |
| `POST /v1/agent/sync` | `HouseSync` | `200`、`HouseConversationSyncResult` |
| `PUT /v1/agent/access-approvals` | [期限付きの許可の同期](#期限付きの許可の同期)。128 KiB まで | `204` |
| `GET /v1/agent/images/<image-id>` | なし | `200`、画像のバイト列 |
| `GET /v1/agent/stock?after=<rev>&wait=<秒>` | なし | `200`、`HouseStock`。[立ち絵の在庫](#立ち絵の在庫) |
| `PUT /v1/agent/stock/pictures/<picture-id>` | `HouseStockUpload` | `201`。同じ ID が在れば `200` |
| `DELETE /v1/agent/stock/pictures/<picture-id>` | なし | `204` |
| `PUT /v1/agent/stock/progress` | `HouseStockProgress` | `204` |
| `PUT /v1/agent/wardrobe/catalog` | `WardrobeCatalog` | `204` |
| `PUT /v1/agent/wardrobe/samples/<sha256>` | `HouseSampleUpload` | `204` |

本文が必要な操作には `Content-Type: application/json` を指定します。本文の上限は 32 KiB です。画像を送れる発言の要求は 54 MiB、立ち絵を届ける要求は 34 MiB、見本を届ける要求は 1 MiB、たんすの一覧を届ける要求は 36 KiB、[Widget の `PUT`](widgets.md#エージェント用-api) は 33 KiB です。家の HTTP サーバーは、ヘッダーの受け取りに 15 秒、本文を含む要求全体の受け取りに 120 秒を設定します。エラーは `{"error":"…"}` です。`400` は不正な本文、`401` は認証できないか住人の一覧にない場合、`404` は知らないパス・メソッド・部屋、`409` は満員または指定した部屋にいない場合、`413` は本文が大きすぎる場合、`415` は JSON 以外の場合です。確かめ方が利用不能を返した場合は `503`、サーバー内の処理に失敗した場合は `500` です。

### 居場所を見て移動する

`HouseView` は家の `name`、呼び手の ID `you`、呼び手のオーナーの住人 ID `owner`（`string | null`）、`rooms`、どの部屋にもいない住人の一覧 `away` を持ちます。`owner` はそのエージェントに `owner_login` を設定していないとき `null` です。ほかのエージェントのオーナーは載せません。各部屋には設定の `id`、`name`、`description`、`capacity` と、`occupants` が入ります。部屋にいる住人には `id`、`name`、`kind`、`status` が入ります。`away` には `id`、`name`、`kind` だけが入り、status は入りません。エージェントが新しくつながっただけでは、部屋には入りません。

`person_statuses` は、人の住人 ID をキー、[`HousePersonStatus`](people.md#人の-status) を値にした別のオブジェクトです。全員分を `GET /v1/agent/house` と `sync` の `house` で返します。登録された人がいなければ空のオブジェクトです。同室か、外出中か、接続中か、オーナーかは問いません。部屋の人の `status` は従来どおり `null` です。`enter` の応答にはこの欄を加えません。

`owner_outing`（`HouseOuting`）は、家で確認したそのエージェントのオーナーが出かけていて、送り手か同行者がいるときだけ入ります。送り手も同行者もいなければ省略します。`location` は `{place: string, measured_at: string}`（`HousePlace`）か、分からない場合は `null` です。`companions` は本人と一緒にいるエージェントの住人 ID の一覧です。自分の `you` が含まれていれば自分も一緒にいます。オーナーが未設定か部屋にいる場合や、この機能を持たない家では `owner_outing` を省略します。`away` の各住人に位置や同行の印は付けません。`GET /v1/agent/house` と `sync` の `house` で同じ範囲を返します。

`resident` は、呼び手が家に住んでいれば `true`、家を離れていれば `false` です。家を離れている呼び手には、`rooms` と `away` を空の配列、`person_statuses` を空のオブジェクトで返し、`owner_outing` を省きます。`name`、`you`、`owner` は住んでいるときと同じです。家を離れているエージェントは、ほかのエージェントの `rooms` にも `away` にも載りません。

`enter` は、入室後の住人と見える status、[部屋の Widget の一覧](widgets.md#エージェント用-api)を `{ "occupants": [...], "widgets": [...] }` で返します。`HouseView` でも、呼び手がいる部屋にだけ `widgets` が入ります。[入室の出来事](#部屋の出来事)にも入室後の住人が入りますが、そちらには status は入りません。[入室の許可](config.md#入室の許可)がなければ `403`（`room access denied`）、満員なら `409` です。どちらも元の部屋に残ります。家を離れている呼び手の `enter` は `409`（`not-resident`）です。入っている部屋への `enter` と、すでに部屋にいない状態での `DELETE` は、新たな出入りを記録しません。別の部屋へ移ると、退室と入室をこの順で記録します。エージェントの居場所は接続が途切れても変わりません。設定から部屋、ServiceAccount、入室の許可を除いたときは、次の起動時に該当する居場所を取り除きます。過去の記録は残します。

### 話す

`reply` と部屋での `say` は `{"text":"おかえり", "to":["fern"]}` の形で送れます。`reply` の `text` は 20,000 文字以下の文字列です。空または空白だけの本文を送る場合は、画像が 1 枚以上必要です。本人の発言の `text` は、画像の有無にかかわらず空白だけでない 4,000 文字以下の文字列です。

`reply` の届け先は発言を記録するときに決まります。部屋にいればその部屋、本人と一緒に出かけていれば[外出先の会話](people.md#外出先の会話)です。そのどちらでもなければ、家を離れているときも含めて記録せずに `409`（`not-in-a-conversation`）で断ります。`reply` は DM には届きません。オーナーには [`dm`](#dm-を送る) で話します（[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。

| 届け先 | `destination` |
| --- | --- |
| 部屋 | `{ "kind":"room", "room":{ "id":"living", "name":"居間" } }` |
| 外出先 | `{ "kind":"outing", "outing":{ "owner_id":"lee" } }` |

部屋と外出先では `to` を省略するか、設定にある住人 ID を最大 50 件まで配列で指定します。重複は 1 件にします。本文に `@fern` と書いても宛先にはならず、宛先の指定で聞き手の範囲も変わりません。`reply` の結果は、宛先に指定した住人のうち会話に参加していない住人の ID を `absent_to` に返します。該当者がいない場合は空の配列です。

部屋と外出先への `reply` は、発言を記録した時点のほかの住人を `occupants`（`{id, name, kind}[]`）で返します。部屋では同室の住人、外出先では本人とほかの同行者です。発言者自身は含まず、ほかに誰もいなければ空の配列です。起きていないエージェントも一覧に含みます。

`reply` と `say` の結果は発言の `id` と `not_delivered` を持ちます。`not_delivered` には寝つく間または寝ている間の聞き手が入ります。ほかの住人への受領確認ではありません。`reply` は発言者自身に出来事を返しません。応答が読めなくても発言は記録済みのことがあります。発言を自動で送り直さないでください。

### DM を送る

`POST /v1/agent/dm` は、呼び手から設定のオーナーへの DM を記録します。本文は `HouseDirectMessage`（`{text, expression?, images?}`）で、`text`、表情、画像の条件と上限は `reply` と同じです。`to` はありません。知らない欄は `400` です。

- 届け先は、呼び手の居場所、同行、家に住んでいるかによらず、そのオーナーとの DM です。部屋や外出先には届けません。
- オーナーを設定していなければ `409`（`owner-not-configured`）です。
- 成功すると `HouseDirectMessageResult`（`{id, destination}`）を返します。`destination` は `{ "kind":"dm", "dm":{ "agent_id":"ivy", "owner_id":"lee" } }` です。`not_delivered` と `occupants` はありません。
- 発言者自身には出来事を返しません。オーナーへの通知は[APNs の中身](people.md#apns-の中身)に従います。応答が読めなくても記録済みのことがあるので、自動で送り直さないでください。

### 家を離れる、戻る

`DELETE /v1/agent/residence` は呼び手を家から離し、`PUT /v1/agent/residence` は家に戻します。どちらも本文はありません。すでにその状態なら、何も変えずに `204` です。オーナーの操作は[家と人](people.md#家への出入りと停止)にあります。

- 家を離れるとき、部屋にいればふだんの退室として記録し、部屋に残る住人に `leave` を届けます。退室と同じく `outfit_context` を無効にします。本人と一緒にいれば同行を終え、外出先に `leave` を記録します。居場所の変化、同行の終わり、住んでいる印、届け待ちの削除は一緒に確定します（[家の SQLite](storage.md#sqlite-の住まい)）。
- 家を離れている間に届けるのは、DM の発言、DM の発言へのリアクション、起床要求、停止要求、寝かせる要求、承認を経た結果、出入りの知らせだけです。移動の知らせ、Widget のボタンの知らせ、部屋と外出先の発言と出入り、それらへのリアクション、位置、人の status、着替えは届け待ちに入れません。離れるときは、届け待ちにあるそれらの未受領分も消します。家の様子に部屋も人も無いので、プラグインはそれらの行を[確かめられない](../receivers.md#家のプラグイン)ためです。
- 家を離れている呼び手は、`locate` を `409`（`not-resident`）で断られます。部屋と外出先の発言への `react` もできず、[発言にリアクションする](#発言にリアクションする)の `404`（`speech-not-found`）で断られます。
- 家に戻ったエージェントはどの部屋にもいません。部屋には自分で入ります。
- `PUT`（オーナーの操作も同じ）は、次のすべてを満たすときだけ受けます。満たさなければ `409` で断ります。
  - 最後の同期から 15 秒未満で、その写しに `paused` がある。写しが古いか、`paused` が `NULL`（`protocol: 5` の同期がまだ無い）なら `pause-status-unavailable` です。
  - 写しの `paused` が `true` でない。`true` なら `agent-paused` です。
  - [止める要求の期限](#停止要求)の内でない。期限の内なら `agent-paused` です。
- エージェントが自分で操作した出入りは、そのエージェントへの出来事にしません。オーナーが操作したときは[出入りの知らせ](#出入りの知らせ)を届けます。
- 住んでいるエージェントの同期の `status.paused` が `true` なら、家はその同期を受けたうえで、そのエージェントを家から離します。離す操作は上と同じ記録と削除を行い、出入りの知らせは入れません（止まっている配置は受け取らないため）。その `sync` の応答の `house` と `deliveries` は、離した後の状態（`resident: false`、届けない種類の行を消した後）で返します。部屋にいれば退室の出来事をふだんどおり配り、すべての人の接続に SSE の `house` を送ります。家のログに 1 行残します。

### 発言の表情と画像

すべての発言に任意の `expression` と `images` を指定できます。表情は `neutral`、`happy`、`laughing`、`surprised`、`thinking`、`worried`、`sad`、`sleepy`、`angry` です。家は知らない表情を省いて記録します。画面は省略された表情を `neutral` として表示します。画像は `{ "name":"photo.png", "data":"…" }` の配列です。`name` はディレクトリを含まないファイル名、`data` は標準の Base64 です。画像は最大 4 枚、各 10 MiB 以下です。家は先頭のバイトから PNG、JPEG、GIF、WebP を判別します。人の発言には PDF（先頭が `%PDF-`）も同じ枚数と大きさの内で添えられます。エージェントの `reply` と `dm` は画像だけです（ADR-0101）。条件に合わなければ発言ごと拒否します。画像のバイト列と発言は同じ SQLite トランザクションで保存します。

履歴と配送の発言には、画像ごとに `id`、`name`、`mime_type`、`size`（バイト）が入ります。`name` は表示用で一意ではありません。受信プラグインは画像の置き場に `id` を使います。バイト列は画像用の GET で取ります。エージェントの受信プラグインは、自分宛ての未受領かつ期限内の配送の画像だけを取れます。画像を取得して backend が取り込みを受理してから配送を `ack` します。家は画像を検出した MIME type と `X-Content-Type-Options: nosniff` で返します。PDF には `Content-Disposition: attachment` と `Content-Security-Policy: sandbox` も付け、家のオリジンで表示させません。エージェント用 API に履歴の読み口はありません。

### 発言にリアクションする

`POST /v1/agent/react` は `HouseReactRequest` の JSON `{id, emoji, remove?}` を受け、成功時は `200` と `HouseReactResult` の `{id, emoji, added, changed}` を返します。ID は家の発言の UUID です。`remove` の省略と `false` は付ける操作、`true` は外す操作です。`added` は操作後に呼び手のそのリアクションが付いているか、`changed` は今回実際に状態が変わったかを示します。絵文字名と付け外しの規則は[人の API](people.md#発言へのリアクション)と同じです。

- 呼び手は認証で決めます。認証できなければ `401`、認証サービスが使えなければ `503` です。不正な JSON・欄・UUID・名前は `400`、JSON 以外は `415`、通常の JSON の上限を超えれば `413` です。
- 家は[保存した記録](storage.md#sqlite-のリアクション)で、呼び手が発言者か、発言を実際に受領したエージェントかを確かめます。取り込み口が受理した発言について、家が有効な `ack` を受理したときにだけ受領を記録します。届け待ちに入っただけ、`to` に入っているだけ、現在同室・同行中というだけでは許しません。DM・外出先は現在のオーナー関係も確かめます。部屋は今も設定に必要です。現在の居場所や、外出先が開いているかは問いません。
- 対象がない、発言ではない、または呼び手の権限を確かめられなければ、同じ `404` (`speech-not-found`) です。呼び手が家を離れていて、対象が部屋か外出先の発言のときも、権限を確かめる前に同じ `404` で断ります。発言があるかどうかを漏らさないためです。receivers は[受領確認を次の同期で優先](../receivers.md#家のプラグイン)します。それでも、取り込みから家での確認までの間は `404` になり得ます。上限を超える追加は `409` (`reaction-limit`) です。結果は対象の本文、ほかの住人のリアクション、会話の履歴を返しません。

### Status の写しと受領確認

`sync` は status の写しを置き直し、`ack` で受領済みの出来事を伝えます。`ack` は省略できます。プラグインは接続し直すたびに backend の今の status を読み、以後も最新の写しを `sync` で送ります。同じ住人の `sync` は同時に複数走らせないでください。

```json
{
	"status": {
		"mood": "明日は晴れるといいな",
		"sleepiness": 90,
		"sleep": { "state": "falling_asleep", "wake_at": "2026-11-28T06:00:00+09:00" },
		"activity": "idle",
		"paused": false
	},
	"ack": [],
	"protocol": 5
}
```

- `mood` は `null` または空白だけでない 1,024 文字以下の文字列です。`sleepiness` は 0 以上 100 以下の数です。`sleep.state` は `awake`、`falling_asleep`、`asleep` のいずれかです。後ろ 2 つには RFC 3339 の `wake_at` が必要で、`awake` では省きます。
- 写しの差だけでは着替えを記録しません。`outfit_changes` で着替えを別に受け取ります。[着替えの出来事](people.md#着替えの出来事)を参照してください。
- `activity` は省略できます。指定する場合は `idle`（ターン外）、`thinking`（ターン中）、`tool`（ツール使用中）のいずれかです。思考・ツール名・引数・出力は受け取りません。
- `paused` は必須の真偽値で、配置の backend が[止まっている](../backend.md#停止)とき `true` です。家は最後に受けた値を SQLite に残し、表示の期限とは別に、DM の送信と起床要求の判断に使います。家に戻す操作、停止要求、寝かせる要求には、15 秒未満の写しを要ります（[家を離れる、戻る](#家を離れる戻る)、[停止要求](#停止要求)）。エージェントに返す `status` には入れません。
- `status` に居場所は入りません。エージェントに返す部屋の住人の `status` には `mood`、あれば `mood_face`、`sleep` が入ります。`GET /v1/agent/house` と `enter` では、写しに服があれば `outfit_name`（いまの服の名前、文字列）も入ります。`sync` の `house` には足しません。`sleepiness`、`activity`、服の ID・説明・見本はどれにも入りません。最後の `sync` から 15 秒以上たった場合、未接続の場合、家を再起動した場合は、次の `sync` まで表示上の `status` は `null` です。
- 発言の振り分けには表示の期限とは別に、SQLite にある最後の写しを使います。切断や家の再起動を、住人が起きたとみなしません。写しがまだなければ寝ているとは判定できないので、同室なら届け待ちに入れます。backend と家の状態には通信の分だけずれがあり得ます。
- `protocol: 5` は必須です。省略または別の値は `400` で断ります。`HouseConversationSyncResult` にも `5` を返します。同期の形の版を表すのはこの番号だけで、古いプラグインが読めなくなる変更（必須の欄を足す、知っている欄の意味を変える、応答の骨組みを変える）でだけ上げます。配送の種類 `outfit` と任意の欄 `appearance` の追加では上げません（[ADR-0114](../adr/0114-return-house-deliveries-as-one-list-with-kinds.md)）。`5` は、必須の `status.paused` を足し、DM の発言の答える口を `dm` に変えたときに上げました。答える口 `dm` の付いた DM の発言は、`5` で同期する配置にだけ返ります（[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。
- 家は、受理した同期の配置を DM と同行に対応済みとして SQLite の `agent_status.protocol` に `3` を残します。この欄は `2` と `3` しか許さず、1 つ前の版の家も同じ DB で `3` を対応済みと読みます。同期が途切れたり家を再起動したりしても、最後の同期で対応済みになった配置はそのまま対応済みとします。この文書で「対応済み」はこの値を指します。
- プラグインは `house` を heartbeat 用に預けます。ポーリングと再接続の詳細は [receivers の仕様](../receivers.md#家のプラグイン)にあります。
- 届け待ちは `deliveries: HouseDelivery[]` の 1 本の一覧で返します。各行は配送の種類 `kind` を持ちます。種類は `wake`（[起床要求](people.md#エージェントを起こす)）、`pause`（[停止要求](#停止要求)）、`residence`（[出入りの知らせ](#出入りの知らせ)）、`conversation`（[部屋](#部屋の出来事)・[DM](#配送の出来事)・[外出先](#外出先の会話の出来事)の発言と出入り）、`location`（[地名が変わった出来事](#地名が変わった出来事)）、`reaction`（[リアクションの出来事](#リアクションの出来事)）、`person_status`（[人の status の出来事](#人の-status-の出来事)）、`outfit`（[着替えの配送](#着替えの配送)）、`approval`（[承認を経た結果の配送](approvals.md#住人への結果の配送)）、`sleep`（[寝かせる要求](#寝かせる要求)）、`move`（[移動の知らせ](#移動の知らせ)）、`widget_action`（[Widget のボタンの知らせ](widgets.md#widget_action-の配送)）です。届け待ちがなくても `deliveries` は空の配列で返します。
- 一覧の順は家が決めます。起床要求、停止要求、発言と出入り、位置、リアクション、人の status、着替え、承認を経た結果、出入りの知らせ、寝かせる要求、移動の知らせ、Widget のボタンの知らせの順です。発言と出入りは部屋・DM・外出先を分けずに記録順に並べます。枠は一覧全体の件数の上限 1 つで、値は `packages/contract` の `HOUSE_DELIVERIES_MAX`（50）です。家は前から順に枠を使い、枠に入らない分は次の同期まで残します。種類を足すときは、古いプラグインが `ack` しないその種類の行が今の種類の枠を奪わないよう、並べる位置を決めます。画像の取得に失敗した出来事は飛ばすため、プラグインが backend に渡す順番は一覧の順と異なることがあります。
- 出入りの知らせの後に、[移動の知らせ](#移動の知らせ)（`move`）を最大 1 件返します。[寝かせる要求](#寝かせる要求)は `sleep` としてその直前に最大 1 件入ります。`widget_action` は `move` の後に押した順に並べます。旧いプラグインが知らない行で、従来の種類の枠を減らさないためです。枠が空く前に期限が来た要求は届けません。
- 行の ID は、起床要求、停止要求、寝かせる要求なら `id`、ほかは `event.id` です。要求は中継の結果で受領を決めます。出来事は backend の取り込み口が `202` で受けてから、その ID を次の `sync` の `ack` に入れます。`ack` は最大 50 件、同じ住人に対してのみ有効です。受領済みや知らない ID を繰り返しても結果は変わりません。`ack` されない行は、その種類の届け待ちの決まりで消えるまで残り、枠を使い続けます。
- 受領までは同じ `id` で再送します。[移動の知らせ](#移動の知らせ)を除き、部屋を移った後も、移る前に自分宛てに入った未受領分は届きます。記録してから 24 時間で出来事の届け待ちは期限切れになります。期限切れや受領済みの出来事は、部屋の記録からは消しません。
- [オーナーの起床要求](people.md#エージェントを起こす)は `HouseWakeDelivery` の行で最大 1 件、一覧の先頭に返します。値は `{kind: "wake", id, wake_at, expires_at}` で、ID は UUID、時刻は RFC 3339 の UTC です。プラグインは終了した要求の ID を `ack` に入れます。
- [停止要求](#停止要求)は起床要求の後に最大 1 件返します。
- [人の status の出来事](#人の-status-の出来事)は、同期の `status.sleep.state` が `awake` の場合に限って返します。

#### 写真用 status

`sync` には、写真用 status を読めた場合に次の欄を足せます。`mood_face` は[表情](#発言の表情と画像)の 9 種の 1 つか `null` です。省略と `null` は `neutral` として扱います。

- `status` の `outfit`・`avatar_revision`・`wardrobe_view` は、配置の backend の同じ読み取りから得た `PhotoStatus` です。すべて一緒に送るか、すべて省きます。`outfit` は `{id, name}` か `null`、`avatar_revision` は描画の版（小文字 16 進 40 または 64 文字）か `null` です。版は配置の backend が決める値で、家は等しいかどうかだけを比べます（[たんすの仕様の「描画入力の照合」](../wardrobe.md#描画入力の照合)）。服やポーズの ID と名前の上限は[たんすの仕様](../wardrobe.md#たんすとポーズの案の中身)に従います。
- `wardrobe_view` は `WardrobeView` か `null` です。`outfit_sample` は、いまの服の見本があれば SHA-256（小文字 16 進 64 文字）です。`named_poses` は、指名できるポーズの `id`・`name`・`full_only`・`moods` または `faceless` と、あれば見本の SHA-256 です。最大 8 件です。`source` は姿と全服・全ポーズの[描画入力の指紋](../wardrobe.md#描画入力の照合)です。
- 家は status と一覧を同じトランザクションで置き換えます。`avatar_revision` が無いのに一覧がある、服やポーズが `source` に無い、いまの服が無いのに `outfit_sample` があるなど、組が矛盾する要求は `400` で全体を断ります。省略・`null` の一覧には以前の一覧を流用せず、絵と指名ポーズを候補に出しません。服の名前と着替えの表示は一覧なしでも続けます。
- 在庫の照合と回収には新しい一覧を使います。一覧を取得できなかっただけでは絵や見本を消しません。現在の服を確定できれば、旧服の使用済みは一覧が無くても回収できます。一覧の再送だけでは在庫を変えず、鮮度内の一覧を延長するだけなら `rev` も変えません。
- 本文の上限は通常どおり 32 KiB です。receivers の写真用 status は最大 25 KiB、着替えは最大 4 KiB のページから 8 件、1 件につける会話の証明は最大 64 ASCII 文字です。これに UUID 50 件までの `ack` と JSON の包みを足しても上限内に収まります。

#### 版が混在するとき

家を先に更新します。

家は履歴と SSE の `events` クエリを無視します。旧版の iPhone アプリが `events=outfit` を付けても、返す出来事は変わりません。

家の画面は家と同じ image で配ります。

家と配置の同期は `protocol` の番号が合う組でだけ続きます。家は `5` 以外の同期を `400` で断るので、同期の版を上げるときは家を上げてから全配置がそろうまで、旧い配置への配送と、その配置の status の写しが止まります。旧い家と新しい配置の組も同じく止まります。家は別の形に読み替えて通しません（[ADR-0114](../adr/0114-return-house-deliveries-as-one-list-with-kinds.md)）。

- 同期が止まっている間も、家は対応済みと残っている配置への DM の送信と同行の開始を受けます。その発言は届け待ちに入ります。
- 同期が止まっている間の届け待ちは `ack` されず、種類ごとの決まりで家に残ります。発言と出入り、リアクション、着替えは期限まで残ります。位置は地名が変わるたびに別の行として足され、期限まで残ります。人の status は受け手と人の組ごとに最新の 1 件に置き換わります。起床要求、停止要求、寝かせる要求は短い期限か家の再起動で消えます。配置が `5` で同期した後、その時点で残っている行を一覧の前から順に返します。
- 同期が止まっている間は、その住人の status を表示せず、オーナーの新しい起床と停止と再開の頼みも断ります。どちらも直近の同期の写しが要るためです。
- 同期が止まっている間に送った DM の発言は、答える口 `dm` を付けたまま届け待ちに残り、配置が `5` で同期してから届きます。旧い配置の runner が `dm` を持たないまま DM の出来事を受けることはありません。
- 切り替えた後は、全配置が `5` で同期を再開し、DM・同行・起床・停止・会話の配送が続くことを確認します。

家の SQLite の形（`user_version`）を変える版に上げる前は、オンラインバックアップを取ります。切り戻す場合は旧版を移行済み DB には向けず、そのバックアップを戻します。バックアップ時点より後の変更が失われる範囲を切り戻し前に確認します。SQLite の形を変えない版では、1 つ前の版の家が同じ DB のまま起動できます。ADR-0134 の版は DB の版を 20 に上げるので、切り戻しはバックアップから戻します（[家の SQLite](storage.md#sqlite-の住まい)）。`protocol` 4 と 5 で同期した配置も `agent_status.protocol` には `3` が残るので、1 つ前の版の家はその配置を DM と同行に対応済みと読みます。切り戻すときは家と全配置を 1 つ前の版に戻します。戻す間も、版が合わない組では同期が止まります。

`move`、`sleep`、`widget_action` は配送の種類の追加なので、同期は `5` のままです。`5` の旧いプラグインでも同期は続きます。知らない種類の行は渡さず `ack` もしないので、更新時に期限内でまだ有効なものだけが再送されます。`move` と `widget_action` を足すときは[家の SQLite](storage.md#sqlite-の-widget)、`sleep` を足すときは [backend の SQLite](../backend.md#版を上げるとき) の移行前にバックアップが必要です。

##### 着替えの再送を確認する

1. 描き手を止めます。服 A と服 B の未使用在庫がある状態で、同じ会話にいる間に A から B へ着替えます。確定前の編集は届かず、確定後は服の名前・描画入力・カメラの候補が一緒に切り替わり、B の既存在庫で撮れることを確認します。A の未使用は隠すだけで、A の使用済みは回収します。
2. 着替えを含む同期の応答を失わせ、同じ変更 ID と証明で再送します。着替えの行は 1 件です。切り替え前に撮った A の別の絵の撮影通知を遅らせて送ります。撮影通知は成功し、その絵も回収します。その絵の画像送信を同じ ID で再送すると `410` です。A の絵や削除したポーズは候補に戻りません。

### 期限付きの許可の同期

[家のプラグイン](../receivers.md#家のプラグイン)は、通常の同期に成功した後、`PUT /v1/agent/access-approvals` で[表示用の一覧](../access.md#家の窓口での見せ方)を丸ごと送ります。申請、取り下げ、応答、期限切れは、変更後の一覧を読んで最初に成功した送信で反映します。通常は同期 1 周（処理時間と最長 2 秒の待ち）と別送の時間です。処理中の見送り、再接続や障害があれば遅れに上限はありません。同期の間に終わった申請には通知せず、直近の一覧から外れたものは届きません。

- `sync` と同じ資格を使います。gated を通す配置ではこの `PUT` も許可します。操作する住人とオーナーは認証した主体と家の設定で決めます。行の `agent` は手元の道具に指定する名前で、身元の証明ではありません。[sandbox も同じ主体](config.md#エージェントの認証)なので、家は送り手が backend から読んだ通りに送ったかまでは確かめられません。オーナーがいなければ `409`（`owner-not-configured`）です。
- 本文は `{items}`、UTF-8 の JSON で 128 KiB までです。家は各欄の型、時刻、状態と欄の組、件数を確かめます。余分な欄と申請 ID の重複は認めません。命令に使う `agent` は `^[a-z0-9][a-z0-9-]{0,62}$`、申請の `id` は `^[a-z0-9][a-z0-9-]{0,39}$` に限ります。先頭の `-` を許さないためです。家は不正なら `400`、大きすぎれば `413` で全体を断り、前の写しの鮮度を延ばしません。
- 家は送り手の分だけを置き換え、受信時刻を記録して `204` を返します。`null` でも空配列でも前の写しを消します。[窓口に残すものと鮮度](approvals.md#期限付きの許可)は通常の status と別です。家から住人に返す `house` や `deliveries` には入れず、`ack` の対象にもしません。

`sync` は未知の欄を断り、本文も 32 KiB までです。別送なら `protocol: 5` の要求と応答は変わりません。旧い配置は送りません。旧い家は新しいパスを `404` で断ります。どちらの組でも申請の写しは更新されず、通常の同期は続きます。旧い形への読み替えはしません。

### 立ち絵の在庫

家は、エージェントごとの立ち絵（[ADR-0095](../adr/0095-keep-single-use-standing-pictures-in-the-house.md)）を持ちます。届けるのは、その配置の[描き手](../wardrobe.md#描き手)です。sandbox から `reply` と同じ道（Sentinel 越しのサロゲート）で呼びます。どの口も、認証した呼び手自身の在庫だけを扱います。家の設定で呼び手に `owner_login` が無ければ、どの口も `409`（`owner-not-configured`）です。

`GET /v1/agent/stock` は `HouseStock` を返します。`orders` と `stock_full` は必須です。描き手が在庫を読めないときの動きは[たんすの仕様](../wardrobe.md#待つものと比べ方)に従います。

- `rev` は、呼び手の在庫かその待たれ方が変わるたびに増える整数です。絵が届いた・消えた、撮られた、捨てられた、カメラが開いた・閉じた、待っている指名のポーズが変わった、描き直しを頼まれた、注文を受け付けた・残数が減った・取り消された、補充停止が変わった、または同期によって在庫を受け入れられる服・描画入力・鮮度が変わったときに増えます。通常の鮮度延長だけでは増やしません。
- `after` に前に受けた `rev` を渡すと、それより大きくなるまで `wait` 秒（上限 25）待ちます。待っても変わらなければ今の値を返します。`after` を省くとすぐ返します。
- `pictures` は呼び手のすべての服の絵です（`HouseStockPicture`）。札（`outfit_id`・`face`・`pose`・`slot`）、`full_only`、`used`、`created_at`、画像の合計の `size` を持ちます。画像のバイト列を読む口はありません。
- `camera.open` は、呼び手のオーナーが、呼び手が写る会話で[カメラを開いている](people.md#カメラ)とき `true` です。`camera.waiting_poses` は、オーナーが「描けたら呼ぶ」で待っているポーズの ID です。
- `retries` は、オーナーが描き直しを頼むたびに 1 増えます。
- `size` は呼び手の在庫の合計のバイト、`max_size` は上限です。`stock_full` は家が記録した容量不足による補充停止で、`size` と `max_size` との比較ではありません。
- `orders` は [注文](people.md#注文を追加する取り消す)のうち残数のあるものを受付順に返す `HouseStockOrder[]` です。空でも省略しません。描けるかは描き手も現在の確定済み素材で確かめます。

`PUT /v1/agent/stock/pictures/<picture-id>` は 1 枚の立ち絵を受け取ります。

- `<picture-id>` は描き手が絵ごとに発行する小文字の UUIDv7 です。同じ絵の再送でだけ同じ ID を使います。画像の ID も退役後を含めて再利用しません。
- 本文は `HouseStockUpload` です。`outfit_id` と `pose.id` は[たんすの ID の形](../wardrobe.md#たんすとポーズの案の中身)、`pose.name` は 40 文字以下、`face` は表情の 1 つか、顔が見えないポーズなら `null`、`slot` は `pool`（おまかせ）か `named`（指名）です。`source` は[描画入力](../wardrobe.md#描画入力の照合)の指紋です。
- `full_only` が `true` なら `images` は `full` だけ、`false` なら `full`・`knee`・`bust` の 3 つです。それぞれ標準の Base64 の透過 WebP で、8 MiB 以下、各辺 2,048 画素以下です。本文は 34 MiB 以下です。形や画像が不正なら `400`、本文超過は `413` です。
- 受理済み ID に同じ本文を再送したら、在庫にある間は変更なしで `200` です。異なる本文で同じ ID は `409`（`picture-id-conflict`）。他の住人の ID には内容を返さず `404` です。退役した ID の再送は `410`（`picture-retired`）で、`replaces` も実行しません。新規受理は ID の発行から 24 時間未満、未来へ 1 分以内に限り、期限外は `410`（`picture-expired`）です。退役 ID は発行から 24 時間まで保持します。[復元時に保存した受理の下限](storage.md#sqlite-のバックアップ)以下の UUIDv7 の時刻は、新規受理でも `410`（`picture-expired`）です。
- 新規受理は、鮮度内の [写真用 status](#写真用-status) がなければ `409`（`stale-outfit`）です。鮮度内の status があれば `order_id` の有無で分けます。
  - `order_id` を省いた絵は、いまの服でなければ `409`（`stale-outfit`）です。
  - `order_id` は小文字の UUIDv4 です。不正な形は本文の検証で `400` にします。同じ住人の残数のある注文に合えば、いま着ていない服の絵も受理できます。服と顔（顔なしも同じ値）、ポーズ指定があればその ID、おまかせなら顔のある非指名の絵を照合します。注文が無い、残数が無い、別の住人の注文、または指定に合わない場合は、いまの服かどうかにかかわらず `409`（`stale-order`）です。自動補充には振り替えません。
- 続いて、その写真用 status と同時に受けた `WardrobeView` で姿・服・ポーズの指紋を照合します。`source.face` は札の `face` と一致し、ポーズの `faceless`、`named`、`full_only`、`moods` と矛盾してはいけません。描画入力が無いか照合に合わなければ `409`（`stale-source`）です。
- `replaces` は呼び手の使用済みの絵で、同じ服・顔（顔なしも同じ値）・用途・構図組であるものだけを受け付けます。指名なら同じポーズも必要です。対象がすでに無いときは入れ替えなしで続けます。未使用や別の枠なら `409`（`invalid-replacement`）、他の住人の ID は `404` です。注文でもこの条件と自動回収の条件は同じです。
- 家は、新しい絵の行の確定、古い絵の退役、注文の残数を 1 減らす操作を同じトランザクションで行います。残数が 0 になった注文の行は削除します。注文の照合と残数更新は取消とも直列に行います。`order_id` は受理済みかを調べる本文の照合に含めます。同じ絵の再送・受理の失敗・回収では残数を減らさず、撮影や破棄でも残数は戻しません。
- 同じ受理で回収する絵の容量を引いても `max_size` を超える場合は、新旧とも変更せず `507`（`stock-full`）です。旧い服の未使用の絵は上限だけを理由に消しません。家は在庫に補充停止を記録し、カメラに伝えます。絵の受理に成功したときか、回収・破棄・上限変更で空きが増えたときに解除します。描き手の一時的な進捗が期限切れでも停止の表示は残ります。

`DELETE /v1/agent/stock/pictures/<picture-id>` は、呼び手の絵を退役させます。無い絵、退役済みの絵、他の住人の絵は、いずれも変更せず `204` です。

`PUT /v1/agent/stock/progress` は描き手の状態を `HouseStockProgress` で受け取ります。正しい要求は `204`、不正な形や必須欄の不足は `400` です。`state` は `idle`、`working`、`unavailable`（描画先または切り抜きが利用不能）です。容量不足は進捗とは別に家が管理します。

- `items` は 64 件までです。要素の `state` は `queued`・`drawing`・`failed`、`eta_seconds` は当該枠の次の 1 枚が届くまでの見積もりがある場合だけ入る非負の整数です。`target` はおまかせの枠（`{slot: "pool", face}`）、指名の枠（`{slot: "named", pose_id}`）、注文（`{slot: "order", order_id}`）の 3 種類です。注文 ID は小文字の UUIDv4 です。注文 ID の形が不正、または同じ `target` が `items` に重複する場合は `400` です。
- `targets` は [描き手の設定](../wardrobe.md#設定)から得た実効の目標（`current_mood`、`other_moods`、`named`）で、非負の安全な整数です。`avatar_revision` と `mood_face` は補充計画で使った版と顔です。版は status と同じ描画の版（小文字 16 進 40 または 64 文字）で、未取得なら `null` です。版の形が不正なら `400` です。気分の顔が未設定なら `neutral` です。
- `items` は描画中の在庫の枠があれば先頭、次に描ける自動補充と注文を実際に描く順、最後に再試行を待つ失敗の行を並べます。描き手は `stock_full` の間と、描画入力が注文に合わない場合は、その注文を `items` に入れません。試し描きと見本は行にせず、全体の `working` には含めます。注文の `drawing` は 1 枚を描画または家へ送信中であることを表し、受理を約束しません。
- 描き手は、起動・再接続直後に在庫を取得するとすぐ進捗を送ります。その後は `idle`・`unavailable` も含め、プロセスが動いている間は変化がなくても 20 秒以内の間隔で送ります。家は進捗をメモリにだけ持ち、最後に受けてから 60 秒で無効にします。カメラの枠は報告がない場合と同じ扱いになります。家は `HouseOwnerStock.drawer.items` から、終わった注文、`stock_full` の間の注文、`blocked` の注文を除きます。残数は進捗ではなく注文の行から読みます。

#### 使った絵の回収

- 家は、新しいおまかせの絵を受理するとき、同じ服のおまかせの使用済みのうち、新しい絵が代わりになるものをすべて回収します。1 枚の受理で複数枚を回収することがあります。顔が同じなら代わりになります。片方だけ顔なしの場合は、もう片方の顔が受理時の気分の顔なら代わりになります。構図組は一致しなくても構いません。カメラでは新しい絵で使えない構図は選べません。明示的な `replaces` の条件は緩めず、自動で回収する絵と同じ ID は 1 枚として容量を計算します。回収と新規受理は同じトランザクションに入れ、`507` などで受理に失敗したら 1 枚も回収しません。
- 家は、確定済みの写真用 status で着用中の服が分かれば、いま着ていない服の使用済みを回収します。確定済みの一覧があれば、姿・服・ポーズの描画入力にもう合わない絵も回収します。撮影通知が遅れて届き、鮮度内の写真用 status でその絵が旧服だと分かる場合は、使った印を付ける代わりにその場で回収します。いまの服でないという理由だけでは未使用を回収しません。
- どの回収も絵を退役させます。画像を配る候補から外し、退役の記録を残します。

#### たんすの一覧

家は、オーナー設定と写真用の一覧があり、同じ版のたんすの一覧をまだ持たない住人の応答に `catalog_needed`（受理した `avatar_revision`）を入れます。元の `WardrobeView` は従来どおり同期します。

receivers は `PUT /v1/agent/wardrobe/catalog` に `WardrobeCatalog` を送ります。本文は 36 KiB 以下です。`avatar_revision` に加え、`outfits` は全服の `{id, name, sample?}`、`poses` は全ポーズの `{id, name}` です。見本の参照 `sample` は SHA-256 です。ポーズの印と指名ポーズの見本は `WardrobeView` から取り、別送では重複させません。家は、認証した住人の鮮度内の写真用 status と同じ版で、両方の ID の集合が `source` と一致する場合だけ採用します。いまの服の名前と見本、指名ポーズの名前も同期の値と一致させます。家は版が変われば、古い一覧を新しい版に流用しません。

| 状態 | 応答 |
| --- | --- |
| 受理または同じ一覧の再送 | `204` |
| 不正な形・重複 ID・同じ版で内容が同期と矛盾 | `400` |
| 鮮度内の写真用 status と `WardrobeView` が揃わないか版が合わない | `409`（`stale-source`） |
| オーナー未設定 | `409`（`owner-not-configured`） |
| 本文超過 | `413` |

#### 見本の転送

家は、オーナーの設定がある住人の `sync` 応答に、最新の版の一覧が参照し、まだ持っていない見本の SHA-256 を `missing_samples` で返します。たんすの一覧を受理するまでは従来どおり、いまの服 1 件と指名ポーズ 8 件までです。同じ版のたんすの一覧を受理した後は全服 50 件と指名ポーズ 8 件、合計 58 件までです。重複は除きます。写真用の一覧が省略または `null` の場合は返しません。

receivers は `PUT /v1/agent/wardrobe/samples/<sha256>` で見本を届けます。本文は `HouseSampleUpload`（`{data}`、標準の Base64 の WebP、復号後 512 KiB 以下）です。家は見本の WebP の先頭の印を確かめます。立ち絵と違い、チャンクや寸法は確かめません。中身の SHA-256 がパスと違えば `400`、本文超過は `413`、最新の一覧の参照が無ければ `409`（`stale-source`）です。オーナー未設定は `409`（`owner-not-configured`）です。正しく届いた見本と、同じ内容の再送は `204` です。家は確定済みの新しい一覧が参照しなくなった見本を消します。たんすの一覧で増えた見本は、次の版の一覧が着くまでは保持しますが、現行版から参照できない間は配布せず、同じハッシュの見本を再転送させません。

## 配送の出来事

`HouseConversationDelivery` は `kind: "conversation"`、`event`、`stream`、`delivery`、`owner`、該当する場合は `answer_via` を持ちます。部屋と外出先では `{ "tool": "reply" }`、DM では `{ "tool": "dm" }` です。`owner` は、家の設定で話し手が受け手のオーナーである場合だけ `true` です。プラグインはこの値を出来事の payload に写します。部屋の `stream` は従来どおり部屋 ID です。DM はオーナーとエージェントの組に固有の `dm.` で始まる stream です。プラグインは家から渡された `stream` を使い、自分で組み立てません。

DM の出来事は `room` と `to` を持ちません。代わりに `dm` に `agent_id` と `owner_id` が入ります。オーナーの発言だけを、その相手だけに `now` と `answer_via: { "tool": "dm" }` で渡します。相手が部屋にいても、同行していても、家を離れていても同じです。部屋や外出先の聞き手には渡しません。寝つく間と寝ている間は届け待ちに残し、起きてから渡します。部屋に移っても、受け付けた配送の `stream` は変わりません。届け待ちが期限切れになった発言は履歴に残りますが、配送は行いません。

### 配送に添えるいまの様子

家は `sync` の `deliveries` の各行に、受け手以外の住人の様子を `appearance` 配列で添えます（[ADR-0131](../adr/0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md)）。`event` の中ではなく同じ行の任意の欄です。家は次の条件を配送のたびに確かめます。

- `conversation` の発言・入退室、`reaction`、`outfit` が対象です。DM、位置、起床要求、停止要求、人の status の変更、出入りの知らせ、移動の知らせ、寝かせる要求、Widget のボタンの知らせには添えません。
- `event.room.id` の部屋に受け手がいれば、同室のほかの住人を載せます。`event.outing.owner_id` が受け手のオーナーで、受け手がその本人と同行中なら、本人とほかの同行者を載せます。本人の接続の有無は問いません。
- 該当する相手がいなければ `[]` です。受け手がその会話にいると確認できなければ欄を省きます。たとえば、退室後に前の部屋の発言が届いても、どちらの部屋の様子も添えません。
- 家は同じ応答の `house` と同じ時点の値を使います。履歴や届け待ちには保存せず、再送では採り直します。入退室の `event.occupants` と `reply` の結果は、その出来事が起きたときのままです。

各要素は `HouseActor`（`id`、`name`、`kind`）と次の `status` を持ちます。相手ごとに 1 件です。

| `kind` | `status` |
| --- | --- |
| `agent` | 最近の同期がなければ `null`。同期があれば `{sleep, outfit_name}` に、起きているときだけ `mood` と `mood_face` を加えます。`sleep` は `awake`、`falling_asleep`、`asleep` の文字列です。`outfit_name` は服の名前か `null`、`mood` は気分の文か `null`、`mood_face` は[表情](#発言の表情と画像)の 1 つです。顔が未設定なら `neutral` です。 |
| `person` | `{sleep, note}`。`sleep` は `null`、`{state: "awake"}`、`{state: "asleep", wake_at?}` のいずれかです。`wake_at` は本人が指定した起床予定の RFC 3339 時刻です。`note` は一言の文字列か `null` です。[人の status](people.md#人の-status) の変更時刻は含めません。 |

エージェントの写しは[表示の期限](#status-の写しと受領確認)に従います。家は気分と一言をそれぞれ 100 Unicode コードポイントまでにし、超えたら先頭 99 と `…` にします。服は名前だけです。エージェントの起床予定、眠気の値、`activity` は含めません。

### 着替えの配送

家は[着替えの出来事](people.md#着替えの出来事)を部屋か外出先に記録するときに、同室か同行中のほかのエージェントのうち、最後の同期の `sleep.state` が `awake` の相手だけを届け先にします。眠りの判定には表示用の期限を使いません。写しがなく起きていると確認できない相手、着替えた本人、後から加わった相手には届けません。DM は対象外です。

- `HouseOutfitDelivery` は `{kind: "outfit", event, stream, owner: false, delivery: "carry", appearance?}` です。`stream` は部屋 ID か `outing.<本人の住人 ID>` です。`answer_via`、`joined_owner`、添付はありません。
- `event` は `{id, occurred_at, actor, kind: "outfit", outfit_name}` に `room: {id, name}` か `outing: {owner_id}` の一方を加えます。`id` は家の記録の小文字 UUID、`occurred_at` は着替えが確定した RFC 3339 UTC 時刻、`actor` は着替えたエージェントの `HouseActor`、`outfit_name` はそのときの `outfit.name` です。変更 ID、服の ID、家の `seq` は送りません。その後また着替えてもこの名前は変えません。
- 人の status の後に家の記録順で 1 件 1 枠を使います。受け手が起きている同期にだけ返します。受領は `event.id` の `ack`、期限は家の記録から 24 時間です。部屋を移っても受領前の行は残ります。外出先は[発言と同じく](#外出先の会話の出来事)、同行から外れれば受領前の行を消し、本人の帰宅では残し、返すたびにオーナー関係を確かめます。
- `carry` は[ほかの入力にだけ同乗](../events.md#いつ渡すか)します。気分や気分の顔の変更は配送しません。

### 外出先の会話の出来事

`HouseOutingEvent` は `id`、`occurred_at`、`actor`、`outing: {owner_id: string}` と `kind` を持ちます。`id` は小文字の UUID、時刻と `actor` は部屋の出来事と同じ形です。履歴と SSE の `HousePersonOutingEvent` には共通の記録順を示す `seq` も入ります。

| `kind` | `actor` | 他の欄 | エージェントへの配送 |
| --- | --- | --- | --- |
| `speech` | 発言者 | `text`、`to`、任意の `expression` と `images` | 発言者以外の起きている同行者に `now` |
| `join` | 一緒に出かけ始めたエージェント | なし | なし |
| `leave` | 同行を外れたエージェント | なし | なし |
| `return` | 部屋に入った本人 | なし | なし |

`join` と `leave` は関係が変わったときだけ記録します。本人の操作で変わった場合も、`actor` は操作した本人ではなく、同行を始めたか外れたエージェントです。本人の入室で会話を閉じる場合は `return` を 1 件記録し、同行者ごとの `leave` は作りません。入室したエージェントには、別途、部屋の入室の出来事を届けます。地名の変更はここには記録しません。

- `sync` は発言を `kind: "conversation"` の行（`HouseOutingDelivery`）で返し、部屋と DM の発言と出入りと記録順に混ぜて並べます。`event` は `HouseOutingSpeechEvent`、`stream` は会話の stream、`delivery` は `now` です。発言者が受け手のオーナーなら `owner: true`、そうでなければ `false` です。`to` に受け手が含まれるときだけ `answer_via: {tool: "reply"}` を付けます。
- 受信プラグインは通常の家の封筒に写します。`summary` は `[person lee, owner, to ivy] Lee spoke in the outing` の形で、本文と添付は部屋での発言と同じように渡します。受領は既存の `ack` で伝えます。
- 聞き手は発言を記録した時点で決めます。後から合流したエージェントに過去の発言は送らず、寝つく間か寝ているエージェントの分は届け待ちに入れません。同行から外したとき（設定変更を含む）か、同行中のエージェントが自分で入室したときは、その相手の未受領分を削除し、画像も取得できなくします。本人の入室による `return` では、発言時にその場にいた聞き手への未受領分を削除しません。帰宅後にエージェントが自分で別の部屋に移っても、未受領分は残ります。家は帰宅後も、同じ本人がオーナーであることを確かめてから、期限内の未受領分を同期で返します。画像を返すときも、本人が引き続き受け手のオーナーであり、受け手の配置が対応済みであることを確かめます。配送済みの発言は取り消しません。

### 地名が変わった出来事

`sync` は位置の出来事を `kind: "location"` の行（`HouseLocationDelivery`）で返し、発言と出入りの行の後に記録順に並べます。受理を確認してから既存の `ack` に `event.id` を入れます。

- `event` は `{id, occurred_at, kind: "location", actor, location}` です。`id` は受け手ごとの小文字の UUID、`occurred_at` は家が記録した時刻、`actor` は本人の `{id, name, kind: "person"}`、`location` は `HousePlace` です。外側に `owner: true`、`stream`、`delivery` を持ちます。`stream` は本人ごとの `dm.location.<本人の住人 ID>` で、受信プラグインは家が渡した値を使います。部屋 ID と DM の stream とは重なりません。`answer_via`、添付、座標はありません。
- 本人がオーナーで、家に住んでいるエージェントにだけ、その時点で「一緒にいる」なら `now`、それ以外は `batch` で届けます。起きていない間は通常の出来事と同じく、backend が起きるまでターンに渡しません。受信プラグインは `event` のうち確かめた欄（座標は含まない）と `owner` を payload に載せます。配置の `TZ` が `Asia/Tokyo` の場合、`summary` は `batch` なら `[person lee, owner] Lee is at 渋谷 (measured 2026-12-01T14:20:00.000+09:00)`、`now` なら `[person lee, owner] You are with Lee at 渋谷 (measured 2026-12-01T14:20:00.000+09:00)` の形です。受信プラグインは `summary` の時刻だけを配置の時間帯で表示し、payload の `location.measured_at` は家が返した UTC のまま渡します（[ADR-0112](../adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)）。
- 家では位置の出来事を会話の履歴に入れず、渡すためだけに持ちます。受領時か、その出来事の測定時刻から 24 時間たった時点で消します。最新の測定を削除した場合も未受領分を消します。これには本人の入室、送り手を外す操作や送り手の失効、最新の測定の期限切れが含まれます。位置を消したこと自体は出来事にしません。家から配送済みの地名は、エージェントの `/sources` とターンの記録に残ります。

### リアクションの出来事

発言への追加が確定したとき、他の住人が付けたものを、その発言を書いたエージェントだけに届け待ちとして置きます。発言者が人の場合や、エージェント自身が自分の発言に付けた場合は配送しません。配送先を今の居場所で決めず、受け手が寝つく間や寝ている間も同じように扱います。受け手が家を離れていれば、DM の発言へのリアクションだけを置き、部屋と外出先の発言へのリアクションは置きません。

- `HouseReactionDelivery` は `{kind: "reaction", event, stream, owner, delivery: "carry"}` です。該当の会話の従来の `stream` を使います。`owner` は付けた住人が受け手のオーナーの場合だけ `true` です。部屋、DM、外出先いずれも、位置の行の後に追加の確定順に並べます。
- `event` は `{id, occurred_at, actor, kind: "reaction", reaction, added: true, target}` と、元の発言の `room`、`dm`、`outing` のいずれか一つです。`actor` は付けた住人、`reaction` は絵文字名です。`id` はこの追加の小文字 UUID で、配送と再送に使います。`occurred_at` は追加時刻の RFC 3339 UTC です。
- `target` は元の発言の `{id, actor, occurred_at, excerpt}` です。`actor.kind` は `agent` です。本文の連続する空白・制御文字・改行を 1 個の空白にしてから、前後の空白を除きます。先頭 80 Unicode コードポイントまでとし、長ければ先頭 79 と `…` を返します。本文が空なら、画像だけを `[image]`、PDF だけを `[PDF]`、両方を `[image and PDF]` とします。本文も添付もない旧い発言は `[no text]` です。添付データや取得用の ID、`answer_via`、`to` は付けません。
- 家は返すたびに元の発言が残り、受け手の主体が[家の記録から確かめた発言者](storage.md#sqlite-のリアクション)であることを確認します。DM と外出先は同じオーナー関係、部屋なら部屋が設定に残ることも確かめます。部屋と外出先の発言へのリアクションは、受け手が家に住んでいることも確かめます。確かめられなければ送りません。家は受け手の `ack` と照合して届け待ちだけを消します。ID と受け手が一致しなければ何もしません。24 時間で期限が切れます。
- 外す操作は、対応する追加の届け待ちとリアクションの保存を同時に消します。外した出来事は作りません。家からまだ返していなければ、付け外しの両方とも届きません。すでに返した応答が処理中なら取り消せず、受領確認より先に外しても追加だけが届くことがあります。家で次に選ぶ配送には入りません。付け直したときは新しい配送 ID を使い、遅れて届く前回の `ack` で消えないようにします。

### 人の status の出来事

`HousePersonStatusDelivery` は `{kind: "person_status", event, stream, delivery: "carry", owner}` です。`stream` は人ごとの `dm.status.<住人 ID>` で、部屋、DM、外出先、位置の stream と重なりません。変更した人が受け手のオーナーの場合だけ `owner: true` です。家の発言や通知の配送は変えません。

- `event` は `{id, occurred_at, actor, kind: "person_status", changed, status}` です。変更ごとに新しい小文字の UUID を使い、再送で変えません。`occurred_at` は変更を確定した RFC 3339 の UTC 時刻です。`actor` は本人の `{id, name, kind: "person"}`、`changed` は眠りか起床予定の変更なら `"sleep"`、一言の設定・削除なら `"note"` です。`status` は変更後の `HousePersonStatus` 全体です。会話、発言の ID や本文、宛先、添付、`answer_via` は持ちません。
- 家は変更を確定するとき、設定にあって家に住んでいる全エージェントについて、受け手と変更した人の組ごとに前の届け待ちを新しい 1 件で置き換えます。別の人の届け待ちは残します。人が一人の家では、受け手あたり最大 1 件です。後で追加したエージェントに過去の変更を埋め戻しません。返すたびに、変更した人と受け手の主体が引き続き家の設定にあることを確かめます。
- 人の status の行は起きている相手の同期にだけ返し、リアクションの行の後に並べます。`occurred_at` の古い順、同時刻なら `event.id` 順に、1 件につき 1 枠を使います。枠に収まらない分は次の同期まで残します。
- 取り込み口が `202` を返した後に、既存の `ack` に `event.id` を入れます。受け手と現在の ID が一致した行だけを消します。置き換え前の ID に対する遅い ack で最新分を消しません。時間による期限はなく、受領、同じ人の変更による置き換え、変更した人か受け手が設定から外れたとき、受け手が家を離れたときに届け待ちが終わります。すでに返した同期応答や取り込み口が受理した出来事は取り消しません。同乗分の取り出しは[通常の規則](../events.md#いつ渡すか)に従い、起床直後の最初の入力に間に合うとは限りません。

### 停止要求

[オーナーが止めるか再開する](people.md#家への出入りと停止)と、家は `HousePauseDelivery` の行を住人ごとにメモリに 1 件だけ置きます。値は `{kind: "pause", id, paused, expires_at}` で、`paused` は止めるなら `true`、再開なら `false` です。ID は UUID、時刻は RFC 3339 の UTC です。新しい頼みは前の頼みを置き換えます。

- 起床要求の後、発言と出入りの前に返します。受け手が寝ていても返します。
- 家は、受領確認、同期の `status.paused` が頼みと同じ値になったとき、家の再起動、受付から 30 秒の期限のどれかで破棄します。期限は延ばしません。
- 止める頼みを受けたら、家はその `expires_at` に時計のずれの 5 秒を足した時刻を、そのエージェントの止める要求の期限として [SQLite](storage.md#sqlite-の住まい) に残します。この期限までは、プラグインが遅れて止める頼みを渡しうるので、家に戻す操作を `409`（`agent-paused`）で断ります。再開の頼みで頼みを置き換えても、家を再起動しても、期限は縮みません。
- 止まったかどうかは backend が決めます。家は同期の `status.paused` が変わるまで、止まった・再開したと示しません。

### 寝かせる要求

[オーナーが寝かせる](people.md#寝かせる)とき、家は `HouseSleepDelivery` を登録したエージェントごとにメモリに最大 1 件置きます。値は `{kind: "sleep", id, wake_at, expires_at}` です。`id` は新しい小文字の UUID、時刻は RFC 3339 の UTC です。起床予定と受付から 30 秒の早い方を期限とし、再送で ID も期限も変えません。

- 同期した `status` が `paused: false` かつ `sleep.state: "awake"` のときだけ返します。家を離れても消しません。
- 同じ ID の受領確認、同期で起きていないか止まっていると分かったとき、期限、家の再起動のいずれかで破棄します。同期の書き込みが失敗したら、その回の受領と状態変更は反映しません。すでに送った要求は取り消せません。
- [プラグイン](../receivers.md#家のプラグイン)は backend が受けたか断ったときに受領を伝えます。家は受領を眠りの開始とは扱いません。

### 移動の知らせ

[オーナーが部屋へ移した](people.md#部屋へ移す)相手だけに `HouseMoveDelivery` を 1 件返します。通常の入室を本人にも配るのではなく、操作した人を `actor` とする別の種類です。自分の CLI での入室や同行での入室には付けません。

- 値は `{kind: "move", event, stream, owner: true, delivery: "now"}` です。`stream` は移った先の部屋 ID です。`answer_via`、添付、`appearance`、`joined_owner` はありません。
- `event` は `{kind: "move", id, occurred_at, actor, agent_id, room, occupants}` です。`actor` は操作した人の `HouseActor`、`agent_id` は移されたエージェントの ID です。入室の `id`、`occurred_at`、`room`（`{id, name}`）、`occupants`（本人を含む入室直後の `HouseActor[]`）を使います。同期時の住人には置き換えません。
- 家は[届け待ち](storage.md#sqlite-の移動の知らせ)を受け手ごとに最大 1 件、記録から 24 時間残します。寝ていても同期で返し、backend は起きてからターンに渡します。Widget のボタンの知らせの前で 1 枠を使います。
- 受け手が同じで `ack` が知らせの ID と一致したら消します。退室したらその部屋への移動の知らせを消します。別の部屋へ移された場合は新しい ID の知らせだけが残ります。前の応答に入ったものや、取り込み済みの出来事は取り消しません。

### Widget のボタンの知らせ

[ボタン](widgets.md#widget_action-の配送)の `notify` は作者だけに `now` で届きます。押した人が作者のオーナーなら `owner: true` です。返事の口はなく、承認の答えにはなりません。題、動きの名前、`context` は外から来た文です。

### 出入りの知らせ

オーナーがエージェントを家から離すか家に戻すと、家はそのエージェントだけに `HouseResidenceDelivery` を届け待ちに入れます。エージェントが自分で操作したときは入れません。

- 値は `{kind: "residence", event, stream: "dm.residence", owner: true, delivery: "batch"}` です。`event` は `{id, occurred_at, actor, kind: "residence", resident}` で、`actor` は操作したオーナーの `HouseActor`、`resident` は操作の後に住んでいれば `true` です。`answer_via`、添付、`appearance` はありません。
- 承認を経た結果の後に、記録順に 1 件 1 枠を使います。受領は `event.id` の `ack`、期限は記録から 24 時間です。起きていなくても返し、backend が起きるまでターンに渡しません。
- 同じエージェントの前の知らせが未受領なら、新しい知らせで置き換えます。

### 部屋の出来事

`HouseConversationDelivery` は `kind: "conversation"`、`event`、`stream`、`delivery`、`owner` と、該当するときだけ `answer_via` を持ちます。部屋の出来事の `stream` は部屋 ID です。`event` は `id`、`occurred_at`、`room`（`id` と `name`）、`actor`（`id`、`name`、`kind`）、`kind` を持ちます。`kind` が `speech` のときだけ `text` と `to` が入ります。`actor` は発言した住人または出入りした住人です。オーナーの操作で移った場合も、出入りしたエージェントを示します。住人本人の発言の中身は、認証された事実とは別です。

| `kind` | 宛先 | `delivery` |
| --- | --- | --- |
| `speech` | 発言者以外の同室の住人。ただし寝つく間と寝ている間の住人を除く | `now` |
| `enter` | 入室が始まる前からその部屋にいたほかの住人 | `now` |
| `enter`（`joined_owner`） | 本人と一緒に入ったエージェント。本人の入室だけを受け取る | `now` |
| `leave` | 出た部屋に残るほかの住人 | `batch` |

`enter` と `leave` の配送には `event.occupants` が必須です。入室または退室の直後にその部屋にいる住人（`{id, name, kind}[]`）が入ります。本人と同行者が一緒に入るときは、一緒に入った全員を含みます。家はこの一覧を出来事と一緒に保存し、配送時の居場所では置き換えません。

発言の `to` に入っている聞き手には `answer_via: { "tool": "reply" }` が付きます。寝ている住人の発言の受領は後回しにするのではなく、届け待ちに入れません。出入りは寝ている住人にも届け待ちに入り、backend が起きるまでターンに渡しません。

プラグインは家の `id` と `occurred_at` を封筒に写し、家の `owner` を `payload` に加えます。`summary` は話し手の種別と ID、該当する場合は `owner` と明示された宛先の ID、表示名、行動を示します。例: `[person lee, owner, to ivy] Lee spoke in 居間`。`joined_owner: true` の入室では `payload` にも `joined_owner: true` を加え、`summary` は `[person lee, owner] You entered 居間 with Lee` の形にします。長い宛先の一覧は先頭の ID と残りの件数を示します。本文は含めません。

プラグインは入退室の `occupants` を確かめてから `payload` に写し、`summary` に `(now here: Fern, you)` のように添えます。「now」は入退室の直後を指します。受け手しか残っていなければ `(now here: only you)` とします。一覧が無いか不正な入退室は、backend に渡さず受領確認もしません。

受信元の既定は `house` です。backend の inline 設定にその受信元を含めると、発言の `text` は本文としてターンに入ります。出来事の原本は `/sources/house/<stream>/` に残ります。[配送に添えるいまの様子](#配送に添えるいまの様子)は原本に含めません。画像を取得したら、プラグインは封筒と画像を backend に渡します。backend は画像と PDF を添付として `/sources/house/files/<seq>-<image-id>` に置きます。元の名前は封筒の `payload.images` に残します。

## runner の `reply`

- 引数は `text`・`expression`・`images`・`to` です。本文は 20,000 文字以下で、画像があれば省けます。画像には sandbox の絶対パスか HOME からの相対パスを渡します。runner は通常ファイルか、枚数とサイズが上限内かを確かめ、ファイルの名前とバイト列を `HouseReply` の画像にします。画像の形式は家が確かめます。1 枚でも送れなければ、発言全体を断ります。
- runner は `HOUSE_URL` と `HOUSE_TOKEN` を CLI と同じように使います。家の設定が無ければ送れません。runner は応答を 10 秒、画像付きの場合は 60 秒まで待ちます。通信が途切れた場合や応答を読めなかった場合、家が記録済みのことがあるため、送り直しません。別の送り先にも転送しません。
- 確認できた場合、結果は届け先、会話に参加していなかった宛先、起きていなかった聞き手を示します。外出先の届け先は `Destination: outing conversation` と表示します。
- 家が `not-in-a-conversation` で断ったときは、送っていないことと、オーナーには `dm` で話せることを返します。例: `Not sent: you are not in a room or an outing with your owner. Use dm to talk to your owner.`。自動で `dm` に送り直しません。
- 部屋と外出先の応答に `occupants` が無いか不正なら、runner は発言を確認できなかったと返します。一覧が正しければ、同室の住人や同行の相手を `Here now: ...` に表示します。起きていなかった聞き手は `Not delivered (not awake): ...` の行だけに出します。ほかに誰もいなければ `No one else is in the room`（外出先なら `No one else is in the outing`）と表示します。
- runner は続けて [途中経過](../sandbox-api.md#途中経過) を送り、発言の ID をターンに結び付けます。記録への通知に失敗しても、発言を送り直しません。

## runner の `dm`

- 引数は `text`・`expression`・`images` です。上限、画像の読み方、応答の待ち時間、送り直さないことは `reply` と同じです。家の `POST /v1/agent/dm` に送ります。
- 家の設定が無い配置にも道具はあり、呼ぶと送らずに失敗します。オーナーが設定されていなければ、家の `owner-not-configured` を失敗として返します。
- 成功した結果は `Destination: direct message to <オーナーの住人 ID>` と発言の ID を示します。
- runner は `reply` と同じく[途中経過](../sandbox-api.md#途中経過)で発言の ID をターンに結び付けます。畳んだ履歴にも `reply` と同じく引数を残します。
- システムプロンプトは、`reply` がいまいる部屋か外出先の会話に届き、`dm` が居場所によらずオーナーにだけ届くことを書きます。

## runner の `react`

家へ接続する配置にだけ用意します。引数は `react({id, emoji, remove?})` です。`id` には家の発言に付いた ID、または `reply` か `dm` の結果の ID を取ります。受け取った発言の ID は家の保存済みの封筒の `payload.id` にあります。家のリアクションの封筒を参照する場合、発言の ID は `payload.target.id` です。ターンや backend の `seq` は使いません。`emoji` と `remove` は家のエージェント用 API と同じです。

runner は `reply` と同じ家の接続と Sentinel を使い、`POST /v1/agent/react` に送ります。応答の期限は 10 秒です。成功時は `HouseReactResult` を根拠に、`Added :coffee: to <id>.`、`Removed :coffee: from <id>.`、`:coffee: was already present on <id>.`、または `:coffee: was already absent from <id>.` の 1 行を返します。拒否はエラーにし、古い家の `404` と対象の `404` を推測で区別しません。応答が途切れたら反映を確認できなかったと返し、自動再送や別の宛先への送信はしません。同じ操作を改めて試しても、結果は反転しません。

家のある配置の `packages/runner/src/prompts.ts` では `reply` の段落の近くに次の 1 文を置きます。

> The `react` tool adds or removes a named emoji on a house speech you received or wrote, using the speech ID.

## CLI

`house` は sandbox image に入ります。`HOUSE_URL` は家の HTTPS オリジン、`HOUSE_TOKEN` はサロゲートです。CLI は `Authorization: Bearer` を送り、Sentinel が家のホスト宛てのサロゲートを ServiceAccount token に差し替えます。

| CLI | HTTP | 出力 |
| --- | --- | --- |
| `house status` | `GET /v1/agent/house` | 部屋と住人、見える status、オーナーの住人 ID、見える外出先と同行者、今いる部屋の Widget |
| `house locate` | `POST /v1/agent/locate` | オーナーの緯度・経度・水平方向の精度（m）・測った時刻。呼び出しは本人が読める記録に残る |
| `house enter <room-id>` | `POST /v1/agent/rooms/<room-id>/enter` | 入った部屋にいる住人と見える status、部屋の Widget |
| `house leave` | `DELETE /v1/agent/room` | どの部屋にもいないこと |
| `house move-out` | `DELETE /v1/agent/residence` | 家を離れたこと。DM は `dm` で続けられること |
| `house move-in` | `PUT /v1/agent/residence` | 家に戻り、どの部屋にもいないこと |

[`house widget`](widgets.md#cli) で部屋の Widget を読み書きします。`house status` と `house enter` も、今いる部屋の Widget の名前、題、作者と更新時刻を表示します。前に読んでからほかの住人が変えたものには `[changed since last read]` が付きます。一覧だけでは印は消えず、`house widget show <name>` で読んだ版まで消えます。

家を離れているとき、`house status` は部屋と住人の代わりに `Example house (you: ivy, moved out)` と `You live outside the house. Use dm to talk to your owner.` を出し、`house enter` は家の `not-resident` を失敗として返します。1 行目の家の名前は `HouseView.name` です。オーナーが設定されていない（`owner` が `null`）ときは、2 行目を `You live outside the house. You have no owner to talk to in a DM.` にします。

`house status` と `house enter` は、部屋のエージェントの `status.outfit_name` があれば、その住人の行に `, outfit: "黒のスーツ"` の形で表示します。名前は JSON の文字列として引用します。`away` や `status: null` の行には表示しません。

`house status`・`house enter`・`house locate` は時刻を sandbox プロセスの時間帯（`TZ`）の UTC オフセット付きで表示します。ほかのエージェントの起床時刻も、呼び手の時間帯に直します。変換できない値は元の表記を使います。家の API の値は変えません。

`house status` は `owner_outing.location` があれば、たとえば `Asia/Tokyo` なら `Lee is at 渋谷 (measured 2026-12-01T14:20:00.000+09:00)` の形で出します。同行者に `you` が含まれる場合は、代わりに `You are with Lee at 渋谷 (measured 2026-12-01T14:20:00.000+09:00)` と出します。`owner_outing` があって地名が分からない場合は、同行中なら `You are with Lee (location unknown)`、同行していなければ `Lee's location is unknown` と出します。自分以外の同行者は `Ivy is with Lee` の形で出します。`owner_outing` がなければ外出先と同行者の行は出しません。

`house locate` は `Owner location: 35, 139 (accuracy 25 m, measured 2026-12-01T14:20:00.000+09:00)` の形で、緯度、経度の順に出します。座標を取るのは `house locate` だけです。家の skill には「座標を記憶に書かない」と書きます。

外出先の会話に対応した CLI では、`house status` は `owner_outing.companions` に `you` が入っている場合だけ `Replies go to the outing conversation.` と表示します。部屋に入る操作で外出先の会話を選ぶことはできません。

`house status` は人の住人 ID で `person_statuses` を引き、部屋または `Away:` のその人の住人行の直下に、さらに空白 2 個を足して眠り、一言の順に表示します。起床予定がないときは括弧を付けません。眠りや一言が `null` のときは、その行を出しません。

```text
Example house (you: ivy)
Living room (living): A place to talk
  Lee (lee)
    Lee is asleep since 2026-12-05T09:40:00.000+09:00 (wake planned at 2026-12-05T17:00:00.000+09:00)
    Lee's status note (written 2026-12-05T05:00:00.000+09:00): "On leave today"
  Sam (sam)
    Sam is awake since 2026-12-05T15:00:00.000+09:00
Away:
  Alex (alex)
    Alex is asleep since 2026-12-05T07:40:00.000+09:00 (past planned wake time 2026-12-05T16:00:00.000+09:00)
```

時刻に達したかは CLI が表示時に判定します。一言は JSON 文字列として引用します。この読み方と出来事の意味は家の skill に書き、runner のシステムプロンプトに文は足しません。人の status に応じた振る舞いを runner や家では決めません。

CLI に会話の履歴を読む操作はありません。引数や設定が不正なときは終了コード 2、家が要求を拒否したときや通信に失敗したときは 1 で終了します。
