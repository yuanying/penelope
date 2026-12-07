# 家のサーバー

家は複数の penelope 配置がつながる独立したプロセスです。[ADR-0074](adr/0074-a-house-server-plugged-in-through-receivers-and-a-cli.md) は配置とのつなぎ方、[ADR-0075](adr/0075-rooms-where-speech-starts-turns-of-awake-residents.md) は部屋と会話の決まりを定めます。人の接続と居場所の関係は [ADR-0082](adr/0082-keep-people-in-rooms-until-they-leave.md) で定めます。

[ADR-0078](adr/0078-route-replies-through-the-house.md) は、発言の届け先、1 対 1、画像の扱いを定めます。[ADR-0079](adr/0079-open-resident-pages-from-the-house.md) は住人の個人のページへのリンクを定めます。[ADR-0080](adr/0080-connect-the-iphone-app-to-the-house.md) は iPhone アプリの接続、[ADR-0085](adr/0085-share-house-unread-and-notify-addressed-speech.md) は共有する未読と通知、[ADR-0086](adr/0086-issue-house-device-credentials-without-expiry.md) は端末の資格を定めます。

[ADR-0088](adr/0088-share-the-owners-location-while-away.md) は外出中の本人の位置共有を、[ADR-0089](adr/0089-let-agents-go-out-with-their-owner.md) は本人とエージェントが一緒にいる条件を定めます。[ADR-0090](adr/0090-route-companion-speech-to-an-outing-conversation.md) は同行者全員で話す外出先の会話を定めます。

[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md) は家が持つ立ち絵の在庫を、[ADR-0097](adr/0097-serve-the-camera-from-the-house.md) はカメラの口を定めます。[ADR-0098](adr/0098-draw-one-time-stock-orders-after-replenishment.md) は一回限りの注文を、[ADR-0099](adr/0099-send-a-wardrobe-catalog-separately-from-status.md) はたんすの一覧の別送を、[ADR-0100](adr/0100-show-stock-to-the-owner-in-the-house.md) はオーナー向けの在庫を定めます。たんす、ポーズの案、描き手は[たんすと立ち絵の仕様](wardrobe.md)にあります。

[ADR-0106](adr/0106-show-peoples-sleep-and-status-note.md) は人の眠りと一言を、[ADR-0107](adr/0107-carry-the-latest-person-status-change.md) はその変更の配送を定めます。

この仕様は家の HTTP API と `house` CLI を扱います。人の画面と iPhone アプリの契約を含め、API の型は [`packages/contract/src/house.ts`](../packages/contract/src/house.ts) に置きます。[receivers のプラグイン](receivers.md#家のプラグイン)と CLI は、サーバーと別のプロセスで動きます。

## 設定

`ghcr.io/yuanying/penelope-house` は `PENELOPE_HOUSE_CONFIG_FILE` が指す JSON を読みます。既定は `/etc/penelope/house.json` です。[APNs の送信設定](#apns-の送信設定)を除き、知らない欄や使えない値があれば起動しません。

```json
{
	"name": "Example house",
	"database": "/data/house.sqlite",
	"listen": { "host": "0.0.0.0", "port": 8080 },
	"rooms": [
		{ "id": "living", "name": "居間", "description": "話をする場所", "capacity": null },
		{ "id": "bath", "name": "風呂", "description": "一人で過ごす場所", "capacity": 1 }
	],
	"agents": [
		{
			"id": "ivy", "name": "アイビー", "service_account": "example/ivy-assistant",
			"avatar_url": "https://ivy.example.com/api/agent/icons/neutral.png",
			"avatar_urls": { "happy": "https://ivy.example.com/api/agent/icons/happy.png" },
			"owner_login": "lee",
			"personal_url": "https://ivy.example.com/"
		},
		{ "id": "fern", "name": "ファーン", "service_account": "example/fern-assistant" }
	],
	"people": [{ "login": "lee", "name": "リー" }],
	"auth": {
		"github": {
			"public_url": "https://house.example.com",
			"client_id": "example-app-id",
			"client_secret_file": "/run/secrets/house-github-client-secret"
		},
		"gated_assertion": {
			"issuer": "https://gate.example.com",
			"jwks_url": "https://gate.example.com/.well-known/jwks.json",
			"public_url": "https://house.example.com"
		}
	}
}
```

- `name`、`rooms`、`agents` は必須です。名前は空白だけでない 128 文字以下の文字列です。文字数の制限は UTF-16 コード単位で数えます。
- 部屋の `id` は一意です。英小文字・数字・`_`・`-` で始まり、以降は `.` も使えます。上限は 128 文字です。`description` は空白だけでない 1,024 文字以下の文字列です。`capacity` は正の整数か、無制限を示す `null` です。既定の部屋や特別扱いする部屋はありません。
- `agents` の `id` は同じ形式で上限 64 文字です。`service_account` は `<namespace>/<name>` で一意です。`owner_login` は `people` に登録した GitHub ログイン名です。大文字と小文字は区別しません。未設定の住人との 1 対 1 は開きません。`dm.` で始まる ID は 1 対 1 と位置の出来事の stream に、`outing.` で始まる ID は外出先の会話の stream に予約し、部屋には使えません。移行前に `outing.` で始まる部屋 ID を改名してください。そのままでは新しい家が設定を拒み、起動しません。
- `avatar_url` は既定の画像、`avatar_urls` は表情ごとの画像の URL です。いずれも任意で、認証情報とフラグメントを含まない HTTP または HTTPS の URL です。指定した表情の絵がない場合は `avatar_urls.neutral`、次に `avatar_url` を使います。ブラウザが画像を取得します。家は画像を代理で取得しません。
- `personal_url` は個人のページの HTTPS URL です。省略した場合や、認証情報・フラグメントを含むなど有効な HTTPS URL でない場合は公開しません。リンク先へ家の認証情報は渡しません。旧画面の `chat_url` は切り替え中の互換に限り受け付けます。
- `people` は省略できます。`login` は GitHub のログイン名です。大文字・小文字を区別せず、小文字にした値を住人 ID として使います。`name` は家での表示名です。人とエージェントの間で ID は重複できません。発言の宛先には住人 ID を使います。
- `web_dir` は[人の画面](#人の画面)のビルド出力を置いたディレクトリです。省くと、家の `dist/` の隣の `web/` を使います。イメージでは `/app/web` で、画面のビルド出力が入っています。ソースから起動するときは `packages/house-web/dist` を指定します。
- `stock` は省略できます。`{"dir": "/data/stock", "max_bytes_per_agent": 536870912}` の形で、[立ち絵の在庫](#立ち絵の在庫)の画像の置き場と、エージェントごとの上限（バイト）を決めます。省いた欄の既定はこの例の値です。`dir` は SQLite と同じ永続の場所に置きます。
- `listen` を省くと `0.0.0.0:8080` です。サーバーの待ち受けは HTTP です。公開側では TLS を終端します。
- SQLite の既定は `/data/house.sqlite` です。イメージは UID/GID 1000 で動きます。SQLite ファイルと WAL を書ける永続ディレクトリを用意し、同じファイルを複数の家のプロセスで開かないでください。

### エージェントの認証

`agents` が空なら、エージェント用 API は全員を拒否します。空でなければ `auth` に次のいずれか、または両方が必要です。

| 設定 | 必須 | 任意 |
| --- | --- | --- |
| `gated_assertion` | `issuer`、`jwks_url`、`public_url` | なし |
| `tokenreview` | `url`、`token_file`、`audiences` | `ca_file` |

- gated の後ろでは `Gated-Assertion` を確かめます。`aud` は `public_url` の小文字のホスト名です。要求の `Host` は使いません。gated 用の audience を持つ ServiceAccount token を `Authorization: Bearer` で gated に渡します。
- TokenReview には家の ServiceAccount の token を `token_file` で渡します。`url` は Kubernetes API server の HTTPS URL です。`ca_file` を省くと Node の既定の CA を使います。`audiences` は 1 つ以上で、Kubernetes API server 自身の audience ではなく、家を呼ぶために発行する token の audience を並べます。家の ServiceAccount には TokenReview の `create` 権限が必要です。
- 両方を設定したときに `Gated-Assertion` があれば、assertion で判定します。失敗しても TokenReview には進みません。assertion がなければ Bearer token を TokenReview で確かめます。
- receivers、sandbox の `reply` と CLI は配置の同じ ServiceAccount として呼びます。receivers には実 token を渡します。sandbox はサロゲートを送り、Sentinel が本物に差し替えます。

### APNs の送信設定

`apns` は省略できます。指定する場合は、次の欄をすべて設定します。

| 欄 | 値 |
| --- | --- |
| `team_id` | 署名鍵を持つ Apple Developer のチーム ID |
| `key_id` | APNs の署名鍵の ID |
| `key_file` | 配置から Secret として渡す `.p8` ファイルのパス。鍵は P-256 の PEM 秘密鍵 |
| `topic` | 配信先アプリの bundle ID。Penelope は `io.github.yuanying.penelope.phone` |

この設定がそろい、鍵が読めて有効で、`auth.github.public_url` が HTTPS のときだけ APNs の送信を有効にします。`apns` の設定が不足・不正の場合や鍵を読めない場合は、APNs の送信だけを止め、家は起動を続けます。

家は APNs へ HTTP/2 で直接送り、端末の登録の `environment` に従って sandbox と production を選びます。ES256 の認証 JWT は 50 分間使い回します。送信の試行は 1 回だけです。`410`、または `400` の `BadDeviceToken`・`DeviceTokenNotForTopic` では、送信に使った登録を消します。その送信を始めた後に登録し直されたものは消しません。送信ログに残すのは登録の識別子と結果だけです。会話、端末の資格、APNs の device token、鍵の値は出しません。

## エージェント用 API

`GET /healthz` と `HEAD /healthz` は認証なしで `200` を返します。`/v1/agent/` 以下の操作は認証済みのエージェントに限ります。操作する住人は認証の結果から決まり、要求に住人の名前を入れる欄はありません。

| 操作 | 要求 | 成功 |
| --- | --- | --- |
| `GET /v1/agent/house` | なし | `200`、`HouseView` |
| `POST /v1/agent/locate` | なし | `200`、`HouseLocationFix`。[本人の座標を頼む](#本人の座標を頼む) |
| `POST /v1/agent/rooms/<room-id>/enter` | なし | `200`、`HouseEnterResult` |
| `DELETE /v1/agent/room` | なし | `204` |
| `POST /v1/agent/reply` | `HouseReply` | `200`、`HouseReplyResult` |
| `POST /v1/agent/react` | `HouseReactRequest` | `200`、`HouseReactResult`。[発言にリアクションする](#発言にリアクションする) |
| `POST /v1/agent/rooms/<room-id>/say`（旧版用） | テキストと `to` | `200`、`HouseSpeechResult` |
| `POST /v1/agent/sync` | `HouseSync` | `200`、`HouseSyncResult` または `HouseConversationSyncResult` |
| `GET /v1/agent/images/<image-id>` | なし | `200`、画像のバイト列 |
| `GET /v1/agent/stock?after=<rev>&wait=<秒>` | なし | `200`、`HouseStockWithOrders`（旧家は `HouseStock`）。[立ち絵の在庫](#立ち絵の在庫) |
| `PUT /v1/agent/stock/pictures/<picture-id>` | `HouseStockUpload` | `201`。同じ ID が在れば `200` |
| `DELETE /v1/agent/stock/pictures/<picture-id>` | なし | `204` |
| `PUT /v1/agent/stock/progress` | `HouseStockProgress` または `HouseStockProgressWithOrders` | `204` |
| `PUT /v1/agent/wardrobe/catalog` | `HouseWardrobeCatalog` | `204` |
| `PUT /v1/agent/wardrobe/samples/<sha256>` | `HouseSampleUpload` | `204` |

本文が必要な操作には `Content-Type: application/json` を指定します。本文の上限は 32 KiB です。画像を送れる発言の要求は 54 MiB、立ち絵を届ける要求は 34 MiB、見本を届ける要求は 1 MiB、たんすの一覧を届ける要求は 36 KiB です。家の HTTP サーバーは、ヘッダーの受け取りに 15 秒、本文を含む要求全体の受け取りに 120 秒を設定します。エラーは `{"error":"…"}` です。`400` は不正な本文、`401` は認証できないか住人の一覧にない場合、`404` は知らないパス・メソッド・部屋、`409` は満員または指定した部屋にいない場合、`413` は本文が大きすぎる場合、`415` は JSON 以外の場合です。確かめ方が利用不能を返した場合は `503`、サーバー内の処理に失敗した場合は `500` です。

### 居場所を見て移動する

`HouseView` は家の `name`、呼び手の ID `you`、呼び手のオーナーの住人 ID `owner`（`string | null`）、`rooms`、どの部屋にもいない住人の一覧 `away` を持ちます。`owner` はそのエージェントに `owner_login` を設定していないとき `null` です。ほかのエージェントのオーナーは載せません。各部屋には設定の `id`、`name`、`description`、`capacity` と、`occupants` が入ります。部屋にいる住人には `id`、`name`、`kind`、`status` が入ります。`away` には `id`、`name`、`kind` だけが入り、status は入りません。エージェントが新しくつながっただけでは、部屋には入りません。

`person_statuses` は、人の住人 ID をキー、[`HousePersonStatus`](#人の-status) を値にした別のオブジェクトです。全員分を `GET /v1/agent/house` と `sync` の `house` で返します。登録された人がいなければ空のオブジェクトです。未対応の家では欄を省きます。同室か、外出中か、接続中か、オーナーかは問いません。部屋の人の `status` は従来どおり `null` です。`enter` の応答にはこの欄を加えません。

`owner_outing`（`HouseOuting`）は、家で確認したそのエージェントのオーナーが出かけていて、送り手か同行者がいるときだけ入ります。送り手も同行者もいなければ省略します。`location` は `{place: string, measured_at: string}`（`HousePlace`）か、分からない場合は `null` です。`companions` は本人と一緒にいるエージェントの住人 ID の一覧です。自分の `you` が含まれていれば自分も一緒にいます。オーナーが未設定か部屋にいる場合や、この機能を持たない家では `owner_outing` を省略します。`away` の各住人に位置や同行の印は付けません。`GET /v1/agent/house` と `sync` の `house` で同じ範囲を返します。

`enter` は `{ "occupants": [...] }` だけを返します。部屋が満員なら元の部屋に残ります。入っている部屋への `enter` と、すでに部屋にいない状態での `DELETE` は、新たな出入りを記録しません。別の部屋へ移ると、退室と入室をこの順で記録します。エージェントの居場所は接続が途切れても変わりません。設定から部屋や ServiceAccount を除いたときは、次の起動時に該当する居場所を取り除きます。過去の記録は残します。

### 話す

`reply` と部屋での `say` は `{"text":"おかえり", "to":["fern"]}` の形で送れます。`reply` の `text` は 20,000 文字以下の文字列です。空または空白だけの本文を送る場合は、画像が 1 枚以上必要です。本人の発言と旧版の `house say` の `text` は、画像の有無にかかわらず空白だけでない 4,000 文字以下の文字列です。

`reply` の届け先は発言を記録するときに決まります。部屋にいればその部屋、本人と一緒に出かけていれば[外出先の会話](#外出先の会話)、そのどちらでもなければ設定したオーナーとの 1 対 1 です。出かけている住人にオーナー設定がなければ `409` (`owner-not-configured`) です。

| 届け先 | `destination` |
| --- | --- |
| 部屋 | `{ "kind":"room", "room":{ "id":"living", "name":"居間" } }` |
| 外出先 | `{ "kind":"outing", "outing":{ "owner_id":"lee" } }` |
| 1 対 1 | `{ "kind":"dm", "dm":{ "agent_id":"ivy", "owner_id":"lee" } }` |

部屋と外出先では `to` を省略するか、設定にある住人 ID を最大 50 件まで配列で指定します。重複は 1 件にします。本文に `@fern` と書いても宛先にはならず、宛先の指定で聞き手の範囲も変わりません。`reply` の結果は、宛先に指定した住人のうち会話に参加していない住人の ID を `absent_to` に返します。該当者がいない場合は空の配列です。

1 対 1 に届く `reply` は `to` を検証せず、指定された JSON 値をそのまま `ignored_to` に返します。`to` を省略した場合だけ `ignored_to` も省略します。

`reply` と `say` の結果は発言の `id` と `not_delivered` を持ちます。`not_delivered` には寝つく間または寝ている間の聞き手が入ります。ほかの住人への受領確認ではありません。`reply` は発言者自身に出来事を返しません。旧版用の `say` では発言者が URL の部屋にいる必要があり、旧版の配置には自分の発言を `batch` で返します。応答が読めなくても発言は記録済みのことがあります。発言を自動で送り直さないでください。

### 発言の表情と画像

旧版用の `say` を除き、すべての発言に任意の `expression` と `images` を指定できます。表情は `neutral`、`happy`、`laughing`、`surprised`、`thinking`、`worried`、`sad`、`sleepy`、`angry` です。家は知らない表情を省いて記録します。画面は省略された表情を `neutral` として表示します。画像は `{ "name":"photo.png", "data":"…" }` の配列です。`name` はディレクトリを含まないファイル名、`data` は標準の Base64 です。画像は最大 4 枚、各 10 MiB 以下です。家は先頭のバイトから PNG、JPEG、GIF、WebP を判別します。人の発言には PDF（先頭が `%PDF-`）も同じ枚数と大きさの内で添えられます。エージェントの `reply` は画像だけです（ADR-0101）。条件に合わなければ発言ごと拒否します。画像のバイト列と発言は同じ SQLite トランザクションで保存します。

履歴と配送の発言には、画像ごとに `id`、`name`、`mime_type`、`size`（バイト）が入ります。`name` は表示用で一意ではありません。受信プラグインは画像の置き場に `id` を使います。バイト列は画像用の GET で取ります。エージェントの受信プラグインは、自分宛ての未受領かつ期限内の配送の画像だけを取れます。画像を取得して backend が取り込みを受理してから配送を `ack` します。家は画像を検出した MIME type と `X-Content-Type-Options: nosniff` で返します。PDF には `Content-Disposition: attachment` と `Content-Security-Policy: sandbox` も付け、家のオリジンで表示させません。エージェント用 API に履歴の読み口はありません。

### 発言にリアクションする

`POST /v1/agent/react` は `HouseReactRequest` の JSON `{id, emoji, remove?}` を受け、成功時は `200` と `HouseReactResult` の `{id, emoji, added, changed}` を返します。ID は家の発言の UUID です。`remove` の省略と `false` は付ける操作、`true` は外す操作です。`added` は操作後に呼び手のそのリアクションが付いているか、`changed` は今回実際に状態が変わったかを示します。絵文字名と付け外しの規則は[人の API](#発言へのリアクション)と同じです。

- 呼び手は認証で決めます。認証できなければ `401`、認証サービスが使えなければ `503` です。不正な JSON・欄・UUID・名前は `400`、JSON 以外は `415`、通常の JSON の上限を超えれば `413` です。
- 家は[保存した記録](#sqlite-のリアクション)で、呼び手が発言者か、発言を実際に受領したエージェントかを確かめます。取り込み口が受理した発言について、家が有効な `ack` を受理したときにだけ受領を記録します。届け待ちに入っただけ、`to` に入っているだけ、現在同室・同行中というだけでは許しません。1 対 1・外出先は現在のオーナー関係も確かめます。部屋は今も設定に必要です。現在の居場所や、外出先が開いているかは問いません。
- 対象がない、発言ではない、または呼び手の権限を確かめられなければ、同じ `404` (`speech-not-found`) です。receivers は[受領確認を次の同期で優先](receivers.md#家のプラグイン)します。それでも、取り込みから家での確認までの間は `404` になり得ます。上限を超える追加は `409` (`reaction-limit`) です。結果は対象の本文、ほかの住人のリアクション、会話の履歴を返しません。

### Status の写しと受領確認

`sync` は status の写しを置き直し、`ack` で受領済みの出来事を伝えます。`ack` は省略できます。プラグインは接続し直すたびに backend の今の status を読み、以後も最新の写しを `sync` で送ります。同じ住人の `sync` は同時に複数走らせないでください。

```json
{
	"status": {
		"mood": "明日は晴れるといいな",
		"sleepiness": 90,
		"sleep": { "state": "falling_asleep", "wake_at": "2026-11-28T06:00:00+09:00" },
		"activity": "idle"
	},
	"ack": [],
	"protocol": 3
}
```

- `mood` は `null` または空白だけでない 1,024 文字以下の文字列です。`sleepiness` は 0 以上 100 以下の数です。`sleep.state` は `awake`、`falling_asleep`、`asleep` のいずれかです。後ろ 2 つには RFC 3339 の `wake_at` が必要で、`awake` では省きます。
- 写しの差だけでは着替えを記録しません。`outfit_changes` で着替えを別に受け取ります。[着替えの出来事](#着替えの出来事)を参照してください。
- `activity` は省略できます。指定する場合は `idle`（ターン外）、`thinking`（ターン中）、`tool`（ツール使用中）のいずれかです。思考・ツール名・引数・出力は受け取りません。
- `status` に居場所は入りません。エージェントに返す住人の `status` には `mood`、あれば `mood_face`、`sleep` だけが入り、`sleepiness`、`activity`、いまの服は入りません。最後の `sync` から 15 秒以上たった場合、未接続の場合、家を再起動した場合は、次の `sync` まで表示上の `status` は `null` です。
- 発言の振り分けには表示の期限とは別に、SQLite にある最後の写しを使います。切断や家の再起動を、住人が起きたとみなしません。写しがまだなければ寝ているとは判定できないので、同室なら届け待ちに入れます。backend と家の状態には通信の分だけずれがあり得ます。
- 1 対 1 に対応したプラグインは `protocol: 2`、外出先の送受信にも対応した配置のプラグインは `protocol: 3` を毎回送ります。家が 3 を受け付けるようにしてから、その配置の runner と受信プラグインを更新します。runner が外出先を `reply` の届け先として扱えるようになるまでは、プラグインは 3 を送りません。
- 家は最後に受理した `sync` の `protocol` を SQLite に保存します。最後が 2 か 3 なら、同期が途切れたり家を再起動したりしても 1 対 1 に対応済みとします。最後が省略、または未同期なら未対応とします。2 と 3 の応答は `HouseConversationSyncResult` で、要求と同じ `protocol` を返します。外出先の発言を返す `outing_pending` は 3 の応答だけに入ります。
- `protocol` を省略した旧版の応答は `{ "house": HouseView, "pending": HouseDelivery[] }` です。旧版には部屋の出来事だけを旧形式で返し、画像と表情は含めません。旧版は 1 対 1 を受け取れず、`ack` もできません。プラグインは `house` を heartbeat 用に預けます。ポーリングと再接続の詳細は [receivers の仕様](receivers.md#家のプラグイン)にあります。
- `pending` は記録順で最大 50 件です。画像の取得に失敗した出来事は飛ばすため、プラグインが backend に渡す順番は記録順と異なることがあります。プラグインは backend の取り込み口が `202` で受けてから、その `id` を次の `sync` の `ack` に入れます。`ack` は最大 50 件、同じ住人に対してのみ有効です。受領済みや知らない `id` を繰り返しても結果は変わりません。
- 受領までは同じ `id` で再送します。部屋を移った後も、移る前に自分宛てに入った未受領分は届きます。記録してから 24 時間で出来事の届け待ちは期限切れになります。期限切れや受領済みの出来事は、部屋の記録からは消しません。
- `protocol: 3` の同期に `X-House-Owner-Wake: 1` を付けたプラグインだけに、[オーナーの起床要求](#エージェントを起こす)を `wake_pending: HouseWakeDelivery` で最大 1 件返します。値は `{id, wake_at, expires_at}` で、ID は UUID、時刻は RFC 3339 の UTC です。届く場合は最大 50 件のうち 1 枠を起床要求に使います。プラグインは終了した要求の ID を `ack` に入れます。

- `protocol: 3` の同期に `X-House-Reactions: 1` を付けたプラグインにだけ、[リアクションの出来事](#リアクションの出来事)を `reaction_pending` で返します。版の数字は変えません。このヘッダーは、プラグインとその backend の両方が同乗する配送を扱える場合だけ付けます。旧家はヘッダーを無視し、新しい家は対応を示さない同期にリアクションを返しません。既存の同期と配送はどちらの場合も続けます。

- `protocol: 3` の同期に `X-House-Person-Status: 1` を付けたプラグインにだけ、[人の status の出来事](#人の-status-の出来事)を `status_pending?: HousePersonStatusDelivery[]` で返します。同期の `status.sleep.state` が `awake` の場合に限ります。今の値を返す `house.person_statuses` はこのヘッダーに依存しません。

#### 写真用 status

`protocol: 3` の `sync` には、家が[写真対応を知らせた](#版が混在するとき)後にだけ次の欄を足します。`mood_face` は[表情](#発言の表情と画像)の 9 種の 1 つか `null` です。省略と `null` は `neutral` として扱います。

- `status` の `outfit`・`avatar_revision`・`wardrobe_view` は、確定済み `avatar/` の同じ読み取りから得た `HousePhotoStatus` です。すべて一緒に送るか、すべて省きます。`outfit` は `{id, name}` か `null`、`avatar_revision` は確定済みの Git ツリー ID（小文字 16 進 40 または 64 文字）か `null` です。服やポーズの ID と名前の上限は[たんすの仕様](wardrobe.md#記憶の中のファイル)に従います。
- `wardrobe_view` は `HouseWardrobeView` か `null` です。`outfit_sample` は、いまの服の見本があれば SHA-256（小文字 16 進 64 文字）です。`named_poses` は、指名できるポーズの `id`・`name`・`full_only`・`moods` または `faceless` と、あれば見本の SHA-256 です。最大 8 件です。`source` は姿と全服・全ポーズの[描画入力の指紋](wardrobe.md#描画入力の照合)です。
- 家は status と一覧を同じトランザクションで置き換えます。`avatar_revision` が無いのに一覧がある、服やポーズが `source` に無い、いまの服が無いのに `outfit_sample` があるなど、組が矛盾する要求は `400` で全体を断ります。省略・`null` の一覧には以前の一覧を流用せず、絵と指名ポーズを候補に出しません。服の名前と着替えの表示は一覧なしでも続けます。
- 在庫の照合と回収には新しい一覧を使います。一覧を取得できなかっただけでは絵や見本を消しません。現在の服を確定できれば、旧服の使用済みは一覧が無くても回収できます。一覧の再送だけでは在庫を変えず、鮮度内の一覧を延長するだけなら `rev` も変えません。
- 本文の上限は通常どおり 32 KiB です。receivers の写真用 status は最大 25 KiB、着替えは最大 4 KiB のページから 8 件、1 件につける会話の証明は最大 64 ASCII 文字です。これに UUID 50 件までの `ack` と JSON の包みを足しても上限内に収まります。

#### 版が混在するとき

新しい家は `protocol: 3` の正常な `sync` 応答に `X-House-Avatar-Photo: 1` を付けます。receivers は同じ接続先の応答でこの値を確認するまでは、`mood_face`・`outfit`・`avatar_revision`・`wardrobe_view`・`outfit_changes` を送らず、見本の転送もしません。応答からこの値が消えたときは追加欄を外します。追加欄つきの `sync` が `400` なら、追加欄だけを除いた要求を一度だけ送り直します。既存の `ack`・`protocol: 3`・`X-House-Owner-Wake` は変えません。この縮退中も通常の同期・同行・起床・会話配送を続けます。描き手は receivers のヘッダーを参照せず、[在庫 GET](#立ち絵の在庫)で独立に対応を確かめます。

家を先に上げます。新しい家と旧配置では、写真の欄がないだけで既存の機能は変わりません。旧 iPhone アプリは `events=outfit` を付けず、着替えの行を受け取りません。新しい iPhone アプリが旧家でカメラの口を使えなければ、背景だけ撮れます。iPhone アプリは履歴や SSE が `events=outfit` を拒んだ場合、同じ口を指定なしで使います。

家の画面は家と同じ image で配るため、履歴と SSE を常に `events=outfit` 付きで読みます。

たんすの一覧と注文は、写真対応に追加する機能です。同期の `protocol` は上げません。receivers は写真対応に加えて `X-House-Wardrobe-Catalog: 1` を確かめてから一覧を送ります。描き手は、現在の接続先の在庫 GET に `orders` があるときだけ、注文を描き、新しい形で進捗を送ります。`orders` が無ければ従来の自動補充だけを行います。旧描き手の進捗は、新しい家でも受理しますが、注文に対応した証明にはなりません。旧配置では一覧や注文が使えなくても、従来のカメラと会話を使えます。

人の status に対応した receivers は、取り込み口が `carry` 対応を示した同期だけに `X-House-Person-Status: 1` を付けます。旧家はこのヘッダーを無視し、旧 receivers は対応を送らないため `status_pending` を受け取りません。読み取り用の追加欄を無視しても、従来の同期と画面を使えます。旧 receivers は新しい家が返した `person_statuses` を heartbeat 用の写しから省けません。気分と部屋の説明を縮めても JSON が 4 KiB を超える場合、写し全体を取り下げます。通常の同期と出来事の配送は続けます。新しい画面では `you.person_status` が無ければ編集を出しません。

移行前に SQLite のオンラインバックアップを取り、切り戻す場合は旧版を移行済み DB には向けず、そのバックアップを戻します。バックアップ時点より後の変更が失われる範囲を切り戻し前に確認します。切替と切り戻しの検証では、旧家と新配置、新家と旧配置、旧アプリと新家の各組み合わせで通常の同期・同行・起床・会話配送が続くことを確認します。

##### 切り戻しと再送の確認

1. 配置は新しい版のまま家を旧版に戻します。写真欄つきの同期が拒まれたら同じ `ack` の通常同期に戻ることと、描き手が在庫 GET の `404` から書き込みに進まないことを確認します。
2. 新しい家に戻し、描き手を止めます。服 A と服 B の未使用在庫がある状態で、同じ会話にいる間に A から B へ着替えます。確定前の編集は届かず、確定後は服の名前・描画入力・カメラの候補が一緒に切り替わり、B の既存在庫で撮れることを確認します。A の未使用は隠すだけで、A の使用済みは回収します。
3. 着替えを含む同期の応答を失わせ、同じ変更 ID と証明で再送します。着替えの行は 1 件です。切り替え前に撮った A の別の絵の撮影通知を遅らせて送ります。撮影通知は成功し、その絵も回収します。その絵の画像送信を同じ ID で再送すると `410` です。A の絵や削除したポーズは候補に戻りません。

### 立ち絵の在庫

家は、エージェントごとの立ち絵（[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md)）を持ちます。届けるのは、その配置の[描き手](wardrobe.md#描き手)です。sandbox から `reply` と同じ道（Sentinel 越しのサロゲート）で呼びます。どの口も、認証した呼び手自身の在庫だけを扱います。家の設定で呼び手に `owner_login` が無ければ、どの口も `409`（`owner-not-configured`）です。

`GET /v1/agent/stock` は `HouseStockWithOrders` を返します。旧家は `HouseStock` を返します。描き手は `200` で家の在庫対応を、応答に `orders` があれば注文対応を確認します。知らないパスの `404` は未対応であり、旧家に対する描き手の動きは[たんすの仕様](wardrobe.md#待つものと比べ方)に従います。

- `rev` は、呼び手の在庫かその待たれ方が変わるたびに増える整数です。絵が届いた・消えた、撮られた、捨てられた、カメラが開いた・閉じた、待っている指名のポーズが変わった、描き直しを頼まれた、注文を受け付けた・残数が減った・取り消された、補充停止が変わった、または同期によって在庫を受け入れられる服・描画入力・鮮度が変わったときに増えます。通常の鮮度延長だけでは増やしません。
- `after` に前に受けた `rev` を渡すと、それより大きくなるまで `wait` 秒（上限 25）待ちます。待っても変わらなければ今の値を返します。`after` を省くとすぐ返します。
- `pictures` は呼び手のすべての服の絵です（`HouseStockPicture`）。札（`outfit_id`・`face`・`pose`・`slot`）、`full_only`、`used`、`created_at`、画像の合計の `size` を持ちます。画像のバイト列を読む口はありません。
- `camera.open` は、呼び手のオーナーが、呼び手が写る会話で[カメラを開いている](#カメラ)とき `true` です。`camera.waiting_poses` は、オーナーが「描けたら呼ぶ」で待っているポーズの ID です。
- `retries` は、オーナーが描き直しを頼むたびに 1 増えます。
- `size` は呼び手の在庫の合計のバイト、`max_size` は上限です。`stock_full` は家が記録した容量不足による補充停止で、`size` と `max_size` との比較ではありません。
- `orders` は [注文](#注文を追加する取り消す)のうち残数のあるものを受付順に返す `HouseStockOrder[]` です。空でも省略しません。描けるかは描き手も現在の確定済み素材で確かめます。

`PUT /v1/agent/stock/pictures/<picture-id>` は 1 枚の立ち絵を受け取ります。

- `<picture-id>` は描き手が絵ごとに発行する小文字の UUIDv7 です。同じ絵の再送でだけ同じ ID を使います。画像の ID も退役後を含めて再利用しません。
- 本文は `HouseStockUpload` です。`outfit_id` と `pose.id` は[たんすの ID の形](wardrobe.md#記憶の中のファイル)、`pose.name` は 40 文字以下、`face` は表情の 1 つか、顔が見えないポーズなら `null`、`slot` は `pool`（おまかせ）か `named`（指名）です。`source` は[描画入力](wardrobe.md#描画入力の照合)の指紋です。
- `full_only` が `true` なら `images` は `full` だけ、`false` なら `full`・`knee`・`bust` の 3 つです。それぞれ標準の Base64 の透過 WebP で、8 MiB 以下、各辺 2,048 画素以下です。本文は 34 MiB 以下です。形や画像が不正なら `400`、本文超過は `413` です。
- 受理済み ID に同じ本文を再送したら、在庫にある間は変更なしで `200` です。異なる本文で同じ ID は `409`（`picture-id-conflict`）。他の住人の ID には内容を返さず `404` です。退役した ID の再送は `410`（`picture-retired`）で、`replaces` も実行しません。新規受理は ID の発行から 24 時間未満、未来へ 1 分以内に限り、期限外は `410`（`picture-expired`）です。退役 ID は発行から 24 時間まで保持します。[復元時に保存した受理の下限](#sqlite-のバックアップ)以下の UUIDv7 の時刻は、新規受理でも `410`（`picture-expired`）です。
- 新規受理は、鮮度内の [写真用 status](#写真用-status) がなければ `409`（`stale-outfit`）です。鮮度内の status があれば `order_id` の有無で分けます。
  - `order_id` を省いた絵は、いまの服でなければ `409`（`stale-outfit`）です。
  - `order_id` は小文字の UUIDv4 です。不正な形は本文の検証で `400` にします。同じ住人の残数のある注文に合えば、いま着ていない服の絵も受理できます。服と顔（顔なしも同じ値）、ポーズ指定があればその ID、おまかせなら顔のある非指名の絵を照合します。注文が無い、残数が無い、別の住人の注文、または指定に合わない場合は、いまの服かどうかにかかわらず `409`（`stale-order`）です。自動補充には振り替えません。
- 続いて、その写真用 status と同時に受けた `HouseWardrobeView` で姿・服・ポーズの指紋を照合します。`source.face` は札の `face` と一致し、ポーズの `faceless`、`named`、`full_only`、`moods` と矛盾してはいけません。描画入力が無いか照合に合わなければ `409`（`stale-source`）です。
- `replaces` は呼び手の使用済みの絵で、同じ服・顔（顔なしも同じ値）・用途・構図組であるものだけを受け付けます。指名なら同じポーズも必要です。対象がすでに無いときは入れ替えなしで続けます。未使用や別の枠なら `409`（`invalid-replacement`）、他の住人の ID は `404` です。注文でもこの条件と自動回収の条件は同じです。
- 家は、新しい絵の行の確定、古い絵の退役、注文の残数を 1 減らす操作を同じトランザクションで行います。残数が 0 になった注文の行は削除します。注文の照合と残数更新は取消とも直列に行います。`order_id` は受理済みかを調べる本文の照合に含めます。同じ絵の再送・受理の失敗・回収では残数を減らさず、撮影や破棄でも残数は戻しません。
- 同じ受理で回収する絵の容量を引いても `max_size` を超える場合は、新旧とも変更せず `507`（`stock-full`）です。旧い服の未使用の絵は上限だけを理由に消しません。家は在庫に補充停止を記録し、カメラに伝えます。絵の受理に成功したときか、回収・破棄・上限変更で空きが増えたときに解除します。描き手の一時的な進捗が期限切れでも停止の表示は残ります。

`DELETE /v1/agent/stock/pictures/<picture-id>` は、呼び手の絵を退役させます。無い絵、退役済みの絵、他の住人の絵は、いずれも変更せず `204` です。

`PUT /v1/agent/stock/progress` は描き手の状態を受け取ります。正しい要求は `204`、不正な形は `400` です。`state` は `idle`、`working`、`unavailable`（描画先または切り抜きが利用不能）です。容量不足は進捗とは別に家が管理します。

- `items` は 64 件までです。要素の `state` は `queued`・`drawing`・`failed`、`eta_seconds` は当該枠の次の 1 枚が届くまでの見積もりがある場合だけ入る非負の整数です。`target` はおまかせの枠（`{slot: "pool", face}`）か指名の枠（`{slot: "named", pose_id}`）です。ここまでは従来の `HouseStockProgress` と同じです。
- 注文対応の描き手は `HouseStockProgressWithOrders` を送ります。`targets` は [描き手の設定](wardrobe.md#設定)から得た実効の目標（`current_mood`、`other_moods`、`named`）で、非負の安全な整数です。`avatar_revision` と `mood_face` は補充計画で使った版と顔です。版は小文字 16 進 40 または 64 文字の Git ツリー ID で、未取得なら `null` です。気分の顔が未設定なら `neutral` です。注文の `target` は `{slot: "order", order_id}` で、注文 ID は小文字の UUIDv4 です。版や注文 ID の形が不正、または同じ `target` が `items` に重複する場合は `400` です。
- 拡張の `items` は描画中の在庫の枠があれば先頭、次に描ける自動補充と注文を実際に描く順、最後に再試行を待つ失敗の行を並べます。描き手は `stock_full` の間と、描画入力が注文に合わない場合は、その注文を `items` に入れません。試し描きと見本は行にせず、全体の `working` には含めます。注文の `drawing` は 1 枚を描画または家へ送信中であることを表し、受理を約束しません。
- 注文に対応した描き手は、起動・再接続直後に在庫 GET で対応を確認してすぐ送ります。その後は `idle`・`unavailable` も含め、プロセスが動いている間は変化がなくても 20 秒以内の間隔で送ります。家は進捗をメモリにだけ持ち、最後に受けてから 60 秒で無効にします。カメラの枠は報告がない場合と同じ扱いになります。家は `HouseOwnerStock.drawer.items` から、終わった注文、`stock_full` の間の注文、`blocked` の注文を除きます。残数は進捗ではなく注文の行から読みます。

#### 使った絵の回収

- 家は、新しいおまかせの絵を受理するとき、同じ服のおまかせの使用済みのうち、新しい絵が代わりになるものをすべて回収します。1 枚の受理で複数枚を回収することがあります。顔が同じなら代わりになります。片方だけ顔なしの場合は、もう片方の顔が受理時の気分の顔なら代わりになります。構図組は一致しなくても構いません。カメラでは新しい絵で使えない構図は選べません。明示的な `replaces` の条件は緩めず、自動で回収する絵と同じ ID は 1 枚として容量を計算します。回収と新規受理は同じトランザクションに入れ、`507` などで受理に失敗したら 1 枚も回収しません。
- 家は、確定済みの写真用 status で着用中の服が分かれば、いま着ていない服の使用済みを回収します。確定済みの一覧があれば、姿・服・ポーズの描画入力にもう合わない絵も回収します。撮影通知が遅れて届き、鮮度内の写真用 status でその絵が旧服だと分かる場合は、使った印を付ける代わりにその場で回収します。いまの服でないという理由だけでは未使用を回収しません。
- どの回収も絵を退役させます。画像を配る候補から外し、退役の記録を残します。

#### たんすの一覧

写真対応と一覧対応の家は、`protocol: 3` の正常な `sync` 応答に `X-House-Wardrobe-Catalog: 1` を付けます。家は、オーナー設定と写真用の一覧があり、同じ版のたんすの一覧をまだ持たない住人の応答に `catalog_needed`（受理した `avatar_revision`）を入れます。元の `HouseWardrobeView` は従来どおり同期します。

receivers は `PUT /v1/agent/wardrobe/catalog` に `HouseWardrobeCatalog` を送ります。本文は 36 KiB 以下です。`avatar_revision` に加え、`outfits` は全服の `{id, name, sample?}`、`poses` は全ポーズの `{id, name}` です。見本の参照 `sample` は SHA-256 です。ポーズの印と指名ポーズの見本は `HouseWardrobeView` から取り、別送では重複させません。家は、認証した住人の鮮度内の写真用 status と同じ版で、両方の ID の集合が `source` と一致する場合だけ採用します。いまの服の名前と見本、指名ポーズの名前も同期の値と一致させます。家は版が変われば、古い一覧を新しい版に流用しません。

| 状態 | 応答 |
| --- | --- |
| 受理または同じ一覧の再送 | `204` |
| 不正な形・重複 ID・同じ版で内容が同期と矛盾 | `400` |
| 鮮度内の写真用 status と `HouseWardrobeView` が揃わないか版が合わない | `409`（`stale-source`） |
| オーナー未設定 | `409`（`owner-not-configured`） |
| 本文超過 | `413` |

#### 見本の転送

家は、オーナーの設定がある住人の `sync` 応答に、最新の版の一覧が参照し、まだ持っていない見本の SHA-256 を `missing_samples` で返します。たんすの一覧を受理するまでは従来どおり、いまの服 1 件と指名ポーズ 8 件までです。同じ版のたんすの一覧を受理した後は全服 50 件と指名ポーズ 8 件、合計 58 件までです。重複は除きます。写真用の一覧が省略または `null` の場合は返しません。

receivers は `PUT /v1/agent/wardrobe/samples/<sha256>` で見本を届けます。本文は `HouseSampleUpload`（`{data}`、標準の Base64 の WebP、復号後 512 KiB 以下）です。中身の SHA-256 がパスと違えば `400`、本文超過は `413`、最新の一覧の参照が無ければ `409`（`stale-source`）です。オーナー未設定は `409`（`owner-not-configured`）です。正しく届いた見本と、同じ内容の再送は `204` です。家は確定済みの新しい一覧が参照しなくなった見本を消します。たんすの一覧で増えた見本は、次の版の一覧が着くまでは保持しますが、現行版から参照できない間は配布せず、同じハッシュの見本を再転送させません。

## 人のログイン

`people` が空でなければ `auth.github` が必須です。`public_url` は家の HTTPS のオリジンです。Web のローカル開発に限り、ループバックの HTTP を使えます。GitHub OAuth App の callback URL に `<public_url>/auth/github/callback` を登録します。`client_secret_file` は OAuth App の秘密を入れた、家から読めるファイルです。エージェント用の認証や別の配置の cookie は人用 API には使えません。

| 要求 | 応答 |
| --- | --- |
| `GET /auth/github/start` | GitHub に `302`。ログインが未設定なら `503` (`login-not-configured`)、試行数が上限なら `429` (`too-many-logins`) |
| `GET /auth/github/callback` | 許可された Web のログインなら cookie を付けて `/` に `302`。ログイン名が一覧に無いか、登録済みの GitHub ID と違えば `403` (`account-not-allowed`)。アプリへの応答は[下記](#iphone-のログインと端末の失効)のとおり |
| `POST /auth/logout` | 同じオリジンから呼ぶ。セッションがあれば、そのセッションと SSE を閉じる。cookie が無効でも、cookie を消す応答を `204` で返す。部屋からは出ない |

ログインの開始と完了には同じブラウザを使います。家は一度限りの `state` と PKCE で GitHub に接続します。`state` の有効期間は 10 分です。GitHub の access token はプロフィールの取得後に破棄します。

家は最初のログインで、設定のログイン名に GitHub の数字の ID を結び付けます。以後、その名前が別の GitHub アカウントに渡っても、そのアカウントを通しません。人の `avatar_url` は GitHub から得た画像 URL で、ログイン時に更新します。アバターが無ければ欄もありません。

セッション cookie は `SameSite=Strict` です。セッションは発行から 30 日まで有効です。家はセッションのトークンのハッシュ、住人、期限を SQLite に置くので、再起動してもログインし直す必要はありません。設定から人を外すと、その人のセッションは無効になります。数字の ID とログイン名の結び付きは残ります。

### iPhone のログインと端末の失効

1. アプリはログインを始めるたびに PKCE の verifier を新しく生成します。verifier は `A–Z a–z 0–9 - . _ ~` の 43〜128 文字です。32 バイトの乱数をパディングなしの base64url にすると 43 文字になります。challenge は verifier の UTF-8 の SHA-256 をパディングなしの base64url にした値です。
2. アプリは `ASWebAuthenticationSession` で家の `GET /auth/app/start?code_challenge=<challenge>&code_challenge_method=S256` を開きます。家は challenge をログインの試行に結び付け、GitHub に `302` で移します。共通の `/auth/github/callback` は Web と同じ `state`、ブラウザの照合、GitHub ID の確認を使います。アプリと家の間の PKCE は、家と GitHub の間の PKCE とは別です。
3. callback は、`people` に登録され、少なくとも 1 人のエージェントの `owner_login` に設定されている人だけに code を発行し、`302` で `penelope://auth?code=<code>` へ返します。Web のセッション cookie は発行しません。GitHub の access token はアプリに渡しません。
4. アプリは同じ家の `POST /auth/app/token` に `HouseAppTokenRequest` (`{code: string, code_verifier: string, device_name: string}`) を JSON で送ります。端末名は前後の空白を除いて 1〜100 Unicode 文字、制御文字・書式文字なしです。code は発行から 5 分間有効です。家は発行時に結び付けた challenge と verifier を照合し、オーナーが引き続き有効なときに限り、code の消費と端末の資格の発行を一度だけ確定します。成功は `200` と `HouseAppTokenResponse` (`{token: string}`) です。端末の資格には期限がありません。
5. アプリは端末の資格を Keychain に保存し、発行元の HTTPS の API にだけ `Authorization: Bearer <token>` で送ります。URL・ログに入れず、Safari・GitHub・別オリジンへのリダイレクト先には渡しません。

- ログインが未設定なら開始・引き換えとも `503` (`login-not-configured`)、家の `public_url` が HTTPS でなければ `503` (`app-login-requires-https`) です。開始時の不正な challenge や方式は `400` (`invalid-code-challenge`)、試行数が上限なら `429` (`too-many-logins`) です。引き換えの不正な本文は `400` です。不明・期限切れ・使用済みの code、対応しない verifier、有効なオーナーに結び付かなくなった code はいずれも `400` (`invalid-grant`) です。
- 有効なアプリの試行と `state`・ブラウザを照合できた callback が失敗したら、`302` で `penelope://auth?error=<code>` に戻します。`error` は家が定めたコードです。GitHub の拒否は `github-denied`、callback に code が無ければ `invalid-request`、引き換えやプロフィール取得の失敗は `github-exchange-failed` または `github-unavailable`、オーナーを確認できなければ `account-not-allowed` です。GitHub の応答の詳細は渡しません。
- 試行の `state`・ブラウザが一致しない場合や試行が期限切れの場合は、アプリへリダイレクトせず `400` (`invalid-state` または `login-expired`) です。Web の callback は GitHub の拒否を `403`、GitHub との通信や引き換えの失敗を `502` で返します。アプリの試行が失敗しても Web のログインに切り替えません。ログイン・引き換えの応答はキャッシュせず、`Referrer-Policy: no-referrer` を付けます。
- code と端末の資格の `token` はそれぞれ独立に 32 バイトの暗号学的乱数をパディングなしの base64url にして発行します。引き換え前の code は家のプロセスのメモリだけに置き、再起動で無効にします。verifier が一致しなければ code は消費しません。
- 家は端末の資格のハッシュ、端末 ID、端末名、人、発行時刻、最終利用時刻を SQLite に保存します。再起動しても資格は有効です。ただし家は起動時に、設定から外れた人やオーナーでなくなった人の端末の資格と通知登録をまとめて失効させてから API を受け付けます。

| 要求 | 認証 | 成功 |
| --- | --- | --- |
| `GET /api/app/devices` | Web セッション cookie | `200`、`HouseAppDevicesResponse` (`{devices: HouseAppDevice[]}`)。本人の有効な端末だけを発行の新しい順に返す |
| `DELETE /api/app/devices/<device-id>` | Web セッション cookie | `204`。本人の指定端末だけを失効させる。他人の ID やすでに無い ID でも `204` |
| `DELETE /api/app/devices/current` | 端末の資格（Bearer） | `204`。呼び出しに使った資格だけを失効させる |

`HouseAppDevice` は `{id: string, name: string, created_at: string, last_used_at: string | null, location_sender?: boolean}` です。位置共有に対応する家では `location_sender` が、現在の送り手の端末にだけ `true` になります。他の端末には `false` を返します。`id` は UUID、時刻は RFC 3339 の UTC です。`last_used_at` は最終利用時刻の目安で、発行後に API を使っていない端末は `null` です。家は端末の資格で認証した要求が成功したとき（SSE を開くときを含む）に、最初の利用なら記録し、以後は前回の記録から 5 分以上経ったときだけ更新します。SSE を開き続けるだけでは更新しません。

家の Web は端末一覧から失効を行えます。アプリから家を外すときは `current` を呼び、端末内の資格を消します。家での失効を確認できなければ、家の Web から失効できることを知らせます。

失効は端末の通知登録も消し、その資格で開いた SSE を閉じます。現在の送り手の失効は、[位置共有を止める](#位置を送る端末)操作にもなります。別の端末や Web セッション、部屋の在室状態と既読は変えません。Web のログアウトも端末の資格には影響しません。

## 人の画面の API

下の表と[既読](#会話の既読)・[前面表示](#前面に表示している会話)の API は、Web セッション cookie と端末の資格（Bearer）のどちらでも呼べます。本人の権限、会話の閲覧条件、`X-House-Connection` の要否は同じです。`Authorization` の認証方式が `Bearer` なら端末の資格だけを確かめ、無効な値を cookie で補いません。別の認証方式（`Basic` など）やヘッダーが無い場合は cookie を確かめます。認証できなければ `401` です。ただし、同じオリジンからの Web のログアウトでは無効な cookie も消します。認証済みでも口が資格の種類を許さない場合は `403` (`wrong-credential`) です。家の Web のログアウトは cookie 用、端末管理と APNs の口は各表の認証に限ります。端末の資格はエージェント用 API や個人のページには使えません。

Web は同じオリジンから呼びます。既読更新、前面表示、人の status の変更、端末失効、Web のログアウトを cookie で呼ぶときは、`Origin` が家の `public_url` と一致しなければ `403` (`wrong-origin`) です。端末の資格で認証した要求では `Origin` と `Sec-Fetch-Site` を判定に使いません。操作に使う `connection` は、その SSE を開いた資格と同じ Web セッションまたは端末の資格に限り有効です。

成功した cookie 認証の画像応答に限り、ブラウザのキャッシュを `Cache-Control: private, max-age=300, immutable` と `Vary: Cookie, Authorization` で許可します。Bearer で取得した画像を含むほかの API 応答と、受信プラグイン用の画像は `Cache-Control: no-store` です。JSON の操作には `Content-Type: application/json` を使います。本文の上限とエラーの形式 (`{"error":"…"}`) はエージェント用 API と同じです。

| 要求 | 成功 | 内容 |
| --- | --- | --- |
| `GET /api/house` | `200`、`HousePersonView` | 自分と間取り。読んでも入室しない |
| `GET /api/rooms/<room-id>/history?before=<cursor>` | `200`、`HouseHistory` | 部屋の記録を新しい順に 50 件まで返す。末尾より古い記録があれば `before` が入る |
| `GET /api/dms/<agent-id>/history?before=<cursor>` | `200`、`HouseDirectHistory` | オーナーだけ。部屋と同じページングで 1 対 1 の履歴を読む |
| `GET /api/images/<image-id>` | `200`、画像のバイト列 | ログインした人が履歴で読める発言の画像だけを返す |
| `GET /api/stream` | `200`、SSE | 間取り、全部屋の発言・出入り、自分がオーナーの 1 対 1、自分の外出先の会話 |
| `POST /api/rooms/<room-id>/enter` | `200`、`HousePersonView` | 同じ接続のまま入る。満員なら `409` (`room is full`) |
| `DELETE /api/room` | `204` | 自分で部屋を出る。すでに部屋にいなければ記録しない |
| `POST /api/rooms/<room-id>/say` | `200`、`HouseSpeechResult` | `HouseSpeech` を今いる部屋に送る。別の部屋や覗くだけの部屋には送れない |
| `POST /api/dms/<agent-id>/say` | `200`、`HouseSpeechResult` | オーナーだけ。出かけている相手に `HouseMessage` を送る。`to` は指定しない |
| `POST /api/agents/<agent-id>/wake` | `202`、`HouseWakeAccepted` | オーナーだけ。`HouseWakeRequest` を対象のプラグインの届け待ちに入れる |
| `PUT /api/me/status/sleep` | `200`、`HousePersonStatus` | 自分の眠りを `HousePersonSleepRequest` で設定 |
| `PUT /api/me/status/note` | `200`、`HousePersonStatus` | 自分の一言を `HousePersonStatusNoteRequest` で設定または削除 |

- 履歴の 3 つの口と `GET /api/stream` は、任意のクエリ `events=outfit` を受け付けます。付けた要求にだけ、[着替えの出来事](#着替えの出来事)を返します。
- `HousePersonView.you` は自分の `id`、`name`、`kind`、対応した家では `person_status`、あれば `avatar_url` を持ちます。`rooms` は設定の順です。各部屋の `occupants` と `away` は、ID で自分や宛先を特定できます。
- `occupants` には `connected` が入ります。接続中のエージェントの `status` は `mood`、`sleep`、0〜100 の `sleepiness` と、写しにあれば `mood_face` と `activity` です。
- `status` を返すエージェントには、写しにいまの服があれば `outfit`（`HouseOutfit`）も返します。`{id, name, changed_at, sample?}` で、`changed_at` は家が着替えを見た RFC 3339 の UTC、`sample` は見本の SHA-256 です。見本は `GET /api/agents/<agent-id>/samples/<sha256>` で取ります。`status` を返さない相手（出かけている住人のオーナー以外、同期が途切れた住人）には `outfit` も返しません。最後の `sync` から 15 秒以上経つと `connected` は `false`、`status` は `null` になります。人は SSE を 1 つ以上開いているとき `connected` が `true` です。人の眠りと一言は別の `person_status` で返します。
- `away` は `id`、`name`、`kind` と、設定されていればアバターと `personal_url` を含みます。人には `connected` が入ります。エージェントには接続中で、閲覧者がその住人のオーナーの場合だけ、`occupants` と同じ形の `status` が入ります。`occupants` にいるエージェントも、設定されていれば同じリンクを持ちます。
- `you`、部屋の `occupants` と `away` にいる人には、[`HousePersonStatus`](#人の-status) を `person_status` として返します。プロフィールはこの間取りの値を使います。未対応の家だけが欄を省きます。エージェントの `status` とその表示範囲は変えません。
- `occupants` と `away` にいるエージェントには、閲覧者が読める最後の発言の表情を任意の `expression: HouseExpression` で返します。部屋の発言、閲覧者がオーナーである 1 対 1 の発言、閲覧者本人の外出先の発言を、共通の `seq` で比べます。ほかの人の外出先の発言は表情に反映しません。最後の発言に表情がなければ `neutral`、対象の発言がなければ省略します。眠りの状態による表示上の切り替えはクライアントが行います。エージェント用の API には追加しません。
- `HousePersonView.direct` は必ず入る、その人がオーナーである住人の一覧です。他の人には 1 対 1 の履歴・発言・画像を `404` とします。`send` は従来どおり `ready`、部屋にいる場合の `in-room`、1 対 1 への対応が未確認の場合の `deployment-unsupported` のいずれかです。相手が本人と一緒にいるときだけ `outing: true` を付けます。`send` は同行を理由には変えません。画面は `outing: true` なら 1 対 1 の送信を無効にします。古いアプリはこの欄を無視しても間取りを読めます。送っても家が `409` (`agent-in-outing`) で断ります。`connected` は家の起動後に同期があり、最後の同期から 15 秒未満の場合に `true` です。`sleeping` は `send` が `ready` で、接続中の相手が寝つく間または寝ている間だけ `true` です。`activity` は写しに値があり、`send` が `ready` で、接続中の相手が出かけていて起きている場合にだけ入ります。起床時刻、気分、眠気はこの一覧に含めません。
- 1 対 1 の履歴は、相手が部屋にいるときも、対応が未確認のときも読めます。送信には部屋の発言と同じ接続の指定が必要です。部屋に移っていたら `409` (`agent-in-room`)、本人と一緒にいるなら `409` (`agent-in-outing`)、最後の同期に `protocol` がないか未同期なら `409` (`deployment-unsupported`) です。最後の同期が 2 か 3 なら `connected` が `false` でも届け待ちに入れます。発言を部屋や外出先に転送しません。
- 本人が送った 1 対 1 の発言には `delivery_status` が入ります。`pending` は届け待ち、`delivered` は配置が `ack` した状態で既読ではなく、`expired` は 24 時間以内に `ack` がなく届け待ちが終わった状態です。エージェントからの発言には入りません。画面では `expired` に「配信期限切れ」と出し、時刻から状態を推測しません。
- 発言者の絵は、`actor.id` と `actor.kind` が一致する住人を、間取りの全 `occupants` と `away` から探します。発言の顔には住人の現在の表情ではなく、その発言の表情を使います。設定から外れた住人や絵の指定が無い住人には、画面側の既定の絵を使います。
- `last_speech` は部屋の最後の発言の `id`、`actor`、`occurred_at`、`text` です。本文は先頭 1 行の 200 文字までで、発言が無い部屋は `null` です。
- 部屋と 1 対 1 の `history` と、SSE の `room` と `dm` の出来事には `seq` が入ります。`seq` は家の記録の中での位置を表す整数で、後の出来事ほど大きくなります。同じ出来事は `history` でも `room` でも同じ `seq` です。部屋の中で連番にはなりません。エージェント用 API の出来事に `seq` は入りません。
- `history` はどの部屋でも読めます。履歴の読み出しも覗きも、居場所・定員・部屋の出来事に影響しません。最初のページでは `before` を付けません。続きは同じ部屋の応答から得た値を渡します。存在しない値や別の部屋の値は `400` です。
- 入る・出る・話す操作には、そのタブまたはアプリが開いた SSE が返した `connection` を `X-House-Connection` ヘッダーに入れます。接続の指定が無いか、切れているか、資格が異なれば `409` (`connection-required`) です。
- `say` の `to` と `not_delivered` はエージェント用 API と同じです。`not_delivered` は寝つく間または寝ていて届け待ちに入れなかった同室のエージェントだけです。話す操作は自動で再送しません。

### 人の status

`HousePersonStatus` は眠りの `sleep` と一言の `note` を持ちます。眠りをまだ記録していなければ `sleep: null`、一言を書いていないか消したなら `note: null` です。旧家が欄を省く場合と、対応済みの家が未設定を示す場合を区別します。

| 欄 | 値 |
| --- | --- |
| `sleep` | `HousePersonSleep`。`{state: "awake", since}` か `{state: "asleep", since, wake_at?}` |
| `note` | `HousePersonStatusNote`。`{text, written_at}` |

`PUT /api/me/status/sleep` の本文は `{state: "awake"}`、または `{state: "asleep", wake_at?}` です。指定する `wake_at` は RFC 3339 の時刻で、家が処理する時刻より後でなければなりません。位置情報の `measured_at` と同様、オフセットを適用する前の年月日が実在するかを確かめます。2 月 30 日のような日付は繰り上げずに拒否します。それ以上の期間の上限は設けません。省略すると予定なしになり、`awake` では指定できません。家は実際に状態が切り替わった時刻を `since` に記録します。最初の手動設定でも `since` を記録します。すでに寝ているときに予定だけを変えたり外したりしても、`since` は変えません。

`PUT /api/me/status/note` の本文は `{text: string | null}` です。`null` は削除です。文字列は前後の空白も含めてそのまま保存し、最大 100 Unicode コードポイントです。空白（Unicode の `White_Space`）と書式文字（`Cf`）を除くと空になる文字列は拒否します。Unicode の制御文字（`Cc`）、行・段落区切り（U+2028・U+2029）、双方向テキストの制御文字 U+202A〜U+202E・U+2066〜U+2069、対応する片割れがないサロゲートを含む文字列も拒否します。ZWJ を含む絵文字のように、それ以外の書式文字を含む文字列は条件を満たせば受け付けます。添付、書式、絵文字の指定欄は設けず、プレーンテキストとして表示します。家は書いた時刻を `written_at` に記録します。どちらの操作でも、検証を通った値が今の値と同じなら、時刻も出来事も増やしません。家が返す時刻は RFC 3339 の UTC です。

- 両方の口で操作できるのは認証済みの人自身の状態だけです。住人 ID は要求に含めません。Web セッション cookie では家と同じ `Origin` が必要で、無いか異なれば `403` (`wrong-origin`) です。端末の資格では `Origin` と `Sec-Fetch-Site` を使いません。SSE の接続指定は不要です。
- 認証できないか、本文を読む間に資格が失効したら `401` です。不正な JSON、未知の欄、不正な状態・時刻・一言は `400`、32 KiB を超える本文は `413`、`application/json` 以外は `415` です。未対応の家では両方の口が `404` です。
- 部屋、1 対 1、外出先で人の発言を記録するとき、本人の眠りが `asleep` なら同じトランザクションで `awake` に戻し、発言時刻を `since` にします。起床予定を外し、一言には触れません。変更の届け待ちも同時に置きます。発言に失敗した場合や、眠りが未設定またはすでに `awake` の場合は何も変えません。
- 手動操作と発言による変更を確定したら、すべての有効な人の接続へ、既存の SSE の `house` で最新の間取りを返します。新しい SSE の種類や会話の行、プッシュ通知は作りません。予定時刻になってもサーバーの状態は変えず、SSE も送りません。画面は現在時刻と比べて表示だけを切り替えます。再接続時は `ready.house`、接続なしで読み直すときは `GET /api/house` を使います。

### エージェントを起こす

`HouseWakeRequest` は `{wake_at: string}` です。クライアントは表示中の眠りの起床予定時刻を RFC 3339 で送ります。Web セッション cookie には家と同じ `Origin` が必要で、違えば `403` (`wrong-origin`) です。端末の資格でも要求できます。SSE の `connection` は不要です。対象がいない場合と、呼び手がそのオーナーでない場合は `404` です。

家は直近 15 秒未満の同期に `asleep` の写しがあり、指定が同じ起床予定の未来の時刻で、プラグインが対応を通知した場合だけ受け付けます。写しが古いか無ければ `409` (`wake-status-unavailable`)、眠りまたは時刻が一致しなければ `409` (`wake-sleep-changed`)、未対応なら `409` (`deployment-unsupported`) です。受け付けた `202` は `{expires_at: string}` を返します。起床の成否は backend が決め、画面は家の状態の写しが `awake` に変わるまで起床済みと表示しません。

届け待ちはメモリに住人ごとに 1 件だけ置きます。同じ要求を再度受けても期限は延ばしません。受領確認、状態または起床予定の変化、プラグインの対応取り消し、家の再起動で破棄します。起床予定時刻と受付から 30 秒のうち、早い方で期限切れにします。別の眠りが同じ `wake_at` を使うと時刻だけでは区別できないため、通常の出来事のように長く再送しません。確認できないときは状態を見てからもう一度操作します。

### 外出中の位置共有

部屋にいないときだけ、本人の外出先を扱います。座標を返すのはエージェント用の `locate` だけです。同期、SSE、会話の履歴、APNs、家のログに座標や精度は入れません。

#### 位置を送る端末

次の操作には有効な端末の資格が必要です。Web セッション cookie では `403` (`wrong-credential`)、認証できなければ `401` です。SSE の `connection` は不要です。本人と端末の ID は資格から引き、要求には入れません。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/app/location/sender` | なし | `200`、`HouseLocationSender` (`{id: string, name: string}`)。この端末を送り手にする |
| `DELETE /api/app/location/sender` | なし | `204`。この端末が送り手なら外す。他の端末の選択は変えない |
| `PUT /api/app/location` | `HouseLocationUpload` | `200`、`HouseLocationUploadResult` (`{kind: "stored" \| "in-room" \| "stale"}`) |

- 送り手は本人ごとに 1 台です。新しい端末を選ぶと、前の端末は自動で外れます。複数の端末が同時に選択を要求したときは、それぞれの選択の確定に `200` を返し、最後に確定した端末を送り手にします。切り替えだけでは最後の測定は消しません。送り手を外したときや送り手を失効させたときは、最後の測定も消します。一緒にいる関係や座標を頼んだ記録は消しません。
- `HouseLocationUpload` は `{place: string, latitude: number, longitude: number, accuracy_m: number, measured_at: string}` です。`place` は端末で地名にした文字列で、前後の空白を除いて 1〜128 UTF-16 コード単位の 1 行です。前後の空白も含め、制御文字・書式文字・行区切り文字は使えません。緯度と経度は十進度で、それぞれ `[-90, 90]` と `[-180, 180]` の有限値です。`accuracy_m` は水平方向の精度をメートルで示す非負の有限値です。`measured_at` は測った時刻を表す RFC 3339 で、家は UTC で返します。不正な本文と、家の受信時刻より 5 分を超えて未来の測定は `400` (`invalid-location`) です。未来でも 5 分以内なら、以下の判定と保存には受信時刻を使います。
- 家は位置を送った端末が現在の送り手でない場合、`409` と `HouseLocationSenderConflict` (`{error: "not-location-sender", sender: HouseLocationSender \| null}`) を返します。`sender` があれば、アプリは「別の iPhone（〈端末名〉）が送っています」と示せます。送り手がいなければ `sender` は `null` です。アプリはこの `409` で別の端末か `null` が返ったとき、または本人の画面の `location_sharing` が `is_sender: false` か `sender: null` を返したとき、自端末の設定をオフにして送信を止めます。他の端末を外す要求は送りません。
- 家は送り手と本人の在室状態を保存時に確かめます。正しい送り手でも、本人が部屋にいれば `in-room` を返して保存しません。測った時刻が本人の最後の退室の 2 分前より古いか、受信時点で測定から 24 時間以上たっているか、保存済みの測定と同じ時刻かそれより古ければ `stale` を返します。最後の退室が記録されていなければ、退室の時刻とは比べません。新しい測定を保存したときだけ `stored` を返します。有効な前回の測定が無いか、その地名と異なるときだけ位置の出来事を作ります。退室後の初回もここに含みます。
- iPhone は「この iPhone から居場所を送る」がオンの間、大きな移動、訪問、アプリを開いたときに測ります。「常に」の許可を求め、地名は端末で求めます。地名が得られなければ送信しません。送り手の iPhone から退室が成功したときも 1 回測ります。Web から退室したときは次に検知するかアプリを開くまで測りません。

#### 本人の画面と座標を頼んだ記録

`HousePersonView.location_sharing`（`HouseLocationSharing`）は、少なくとも一人のエージェントのオーナーである閲覧者にだけ、閲覧者自身の情報を返します。`sender` は今の `HouseLocationSender` か `null` です。`is_sender` は端末の資格で取ったときだけ入り、呼び出し元の端末が送り手かどうかを表します。`outing` は本人が出かけていれば `HouseOuting`、部屋にいれば `null` です。ほかの人については返しません。位置、送り手または「一緒にいる」が変わったら、家は本人の接続に新しい `house` を送ります。`is_sender` は接続が使う資格で決まるため、SSE の `ready` に入れる `house` と、その後の `house` イベントは接続ごとに作ります。

本人のプロフィールには、出かけているときの地名と測った時刻を表示します。位置がなければ分からないと表示します。送り手の名前は本人の画面と Web の端末一覧に出せます。本人の画面にも座標は返しません。

`GET /api/location/reads` は Web セッション cookie または端末の資格で、`200` と `HouseLocationReadsResponse` (`{reads: HouseLocationRead[]}`) を返します。`reads` は閲覧者本人について残っている記録の新しい順の一覧です。`HouseLocationRead` は `{agent: {id: string, name: string, kind: "agent"}, requested_at: string}` です。名前は要求時の表示名、時刻は RFC 3339 の UTC です。記録がなければ空の配列です。SSE の `connection` は不要です。

#### 本人の座標を頼む

`POST /v1/agent/locate` は、家で確認した呼び手のオーナーについてだけ、`HouseLocationFix` (`{latitude: number, longitude: number, accuracy_m: number, measured_at: string}`) を返します。本人が出かけており、有効な位置が期限内にある場合だけ `200` です。オーナーを確認できないか、返せる位置がなければ `404` (`location-unavailable`) です。呼び手が一緒にいるかどうかは閲覧条件を変えません。

家は `200` を返す前に、呼び手と要求時刻を本人の座標の記録に確定します。記録できなければ `500` を返し、座標は返しません。`404` のときは記録しません。応答は `Cache-Control: no-store` です。繰り返すと別の要求として記録します。

### 一緒にいる

次の操作には Web セッション cookie または端末の資格が必要です。認証できなければ `401` です。cookie での操作は同じ `Origin` が必要で、異なれば `403` (`wrong-origin`) です。SSE の `connection` は不要です。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/outing/companions/<agent-id>` | なし | `204`。そのエージェントと一緒に出かける。すでに一緒なら変えない |
| `DELETE /api/outing/companions/<agent-id>` | なし | `204`。そのエージェントを外す。すでに外れていても成功 |

- 相手が存在しないか、呼び手がそのオーナーでなければ `404` です。始める操作は本人か相手が部屋にいれば `409` (`not-away`) です。相手の最後の同期が `protocol: 3` でなければ、未同期も含め `409` (`deployment-unsupported`) です。位置や送り手の有無、接続や睡眠の状態は問いません。相手のプロフィールか 1 対 1 から操作できます。本人の画面だけで同行者を出かけている一覧の本人のそばに並べ、同行者のプロフィールには「〈本人〉と一緒にいる」と「外す」を出します。
- 本人の入室に成功したら、本人を先に定員に数えます。一緒にいるエージェントは住人 ID の昇順に空いている枠へ入ります。枠が足りないエージェントは出かけたままです。入室できたかどうかにかかわらず、本人との「一緒にいる」は全員について終わります。本人が満員で入れなければ誰も動かず、「一緒にいる」も変えません。
- 本人の入室、同行者の入室と関係の終了、位置の削除は一緒に確定します。エージェントが自分で入室に成功したときは、そのエージェントだけ「一緒にいる」を終えます。設定から本人、相手、またはそのオーナー関係が外れたときは、起動時に同行を終え、外出先に `leave` を記録します。同行中の相手が旧版に切り戻され、3 より古い形式で同期した場合も外します。位置が消えても、それだけでは「一緒にいる」を終えません。
- 入室は各住人の通常の `enter` として記録します。同行して入れたエージェントは、本人の `enter` だけを `now` で受けます。同じ入室で部屋に入った同行者どうしには、互いの `enter` を届けません。本人の `enter` を同行者に渡すときだけ、`HouseConversationDelivery` に `joined_owner: true` を付けます。`answer_via` は付けません。寝ていれば入室だけが先に確定し、出来事は起きてから届きます。人の部屋履歴や他の受け手への配送には同行の印を出しません。

### 外出先の会話

本人ごとに `outing.<本人の住人 ID>` の stream を一つ持ちます。最初の同行で開き、本人が入室するか、最後の同行者が外れたら閉じます。次の外出では同じ stream を使います。部屋や 1 対 1 の履歴には混ぜません。位置や送り手の有無は開閉に影響しません。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `GET /api/outing/history?before=<cursor>` | なし | `200`、`HouseOutingHistory` (`{events: HousePersonOutingEvent[], before?: string}`) |
| `POST /api/outing/say` | `HouseSpeech` | `200`、`HouseSpeechResult` |
| `POST /api/outing/read` | `HouseReadRequest` | `204` |

- Web セッション cookie と端末の資格を受け付けます。対象は呼び手本人の会話だけです。認証できなければ `401`、まだ本人の会話が存在しないときは `404` です。部屋の履歴と同じく新しい順で 50 件ずつ読めます。閉じていても履歴・画像・既読は使えます。画像は既存の `GET /api/images/<image-id>` を使い、本人以外には `404` です。
- 発言の本文、表情、画像と `to` は部屋で話す操作と同じです。部屋での発言と同じ `X-House-Connection` が必要で、接続が無効なら `409` (`connection-required`) です。履歴と既読には接続の指定は不要です。入力や `before` が不正なら `400` です。既読の `through` に指定した出来事の `id` が本人の外出先の会話になければ `404` です。
- 家は発言の確定時に、会話が開いていることと参加者を確かめます。閉じていたら `409` (`outing-closed`) です。発言を部屋や 1 対 1 に転送しません。本人と、確定時にその本人と一緒にいるエージェントだけが聞き手です。エージェントは `reply` で話し、過去の履歴を読む口を持ちません。
- `HousePersonView.outing_chat`（`HouseOutingChat`）は本人の会話が作られてから `{owner_id: string, open: boolean}` を返します。`open: false` は履歴を読めるが話せない状態です。SSE の `house` も値を返し、出来事は本人の接続にだけ `outing` として送ります。合流・離脱・帰宅の行も履歴と SSE に含めます。
- 最初の `join` と同じトランザクションで、その時点の最新の `seq`（`join` の `seq`）を本人の外出先の既読位置として作ります。外出先の既読は本人の会話で Web とアプリが共有します。`HouseUnread.outing` はその未読数で、会話がなければ省略します。自分の発言と、発言以外の出来事は数えません。閉じても未読位置と件数は引き継ぎます。エージェントの発言の未読は `badge` にも数えます。`PUT /api/stream/view` で外出先を前面に表示しているときは `conversation: {kind: "outing"}` を送ります。発言通知と前面表示での抑制は 1 対 1 と同じです。

### 発言へのリアクション

| 要求 | 対象にする会話 |
| --- | --- |
| `PUT /api/rooms/<room-id>/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手が今いる部屋 |
| `PUT /api/dms/<agent-id>/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手がオーナーの 1 対 1 |
| `PUT /api/outing/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手本人の外出先 |

- `PUT` は付け、`DELETE` は外します。本文は不要で、成功はどちらも `204` です。認証は Web セッション cookie または端末の資格で行います。認証できなければ `401`、cookie の `Origin` が家と異なるか無ければ `403` (`wrong-origin`) です。SSE の `connection` は不要です。
- 履歴を読める発言だけが対象です。指定した会話に発言がない、出入りなど発言以外を指定した、または会話を読めなければ、同じ `404` (`speech-not-found`) です。読める部屋の発言でも、その部屋にいなければ `say` と同じ `409` (`you are not in that room`) です。
- 1 対 1 は相手が部屋や外出先にいても、外出先は会話を閉じていても操作できます。家は呼び手自身の状態だけを変更します。
- `<id>` は発言の UUID です。`<emoji>` は URL のパス 1 要素として符号化した、コロン無しの Slack 式の名前です。例えば `coffee`、`%2B1` です。家は一度だけ復号します。大文字小文字や別名を変換せず、対応表に載るキーと照合します。不正な UUID・符号化は `400`、知らない絵文字名は `400` (`unknown-emoji`) です。Web と家は、同じ生成済みの名前と文字の表を `@penelope/contract/emoji-names` から読みます。`@penelope/web-ui` も `@penelope/contract` に依存させます。家は名前だけを検証し、対応表の自前のキーだけを `Object.hasOwn` などで認めます。iPhone 用の表も同じ元データと版から生成し、アプリに同梱します。名前一覧を取得する API は設けません。
- 生成スクリプト `packages/contract/scripts/emoji-names.ts` は、選ぶ画面の種類・表示順と日本語の検索語を `@penelope/contract/emoji-picker` に分けて出力します。検索語の元は `emojibase-data` の `ja/data.json` の `label` と `tags`（MIT）です。Web は選ぶ画面を開くときにこの追加データを読み込み、家は読み込みません。
- 同じ住人・発言・名前の追加済みのものを付け直したり、付いていないものを外したりしても成功します。重複の行、SSE、エージェントへの配送は作りません。1 人が 1 発言に付けられる名前は最大 10 個（`HOUSE_REACTION_LIMIT_PER_USER`）です。名前ごとに数え、上限に達したときの新規追加だけを `409` (`reaction-limit`) にします。別の住人の操作で枠が埋まることはありません。1 回の要求で操作する名前は 1 個です。

#### 履歴と SSE

- 対応する家は、履歴と `room`・`dm`・`outing` の発言に `HouseReactionState` を返します。発言以外には付けません。未対応の家は両方の欄を省略します。`reactions` は `HouseReactionGroup[]` で、付いていなければ `[]` です。グループは `{emoji, count, actors, mine}` です。絵文字名の昇順で返し、人数は `actors.length` です。`actors` は付けた順の `HouseActor[]`（同時刻ならリアクション ID 順）です。`mine` は閲覧者の認証済みの主体から接続・要求ごとに決めます。
- 実際に状態が変わったときは、履歴を読める人の SSE に別のイベント名 `reaction` で `HouseReactionUpdate` を送ります。形は `{kind: "reaction", id, seq, conversation, reactions, reaction_version}` です。`id` と `seq` は対象の発言の値です。差分ではなく、その人用の状態一式です。変更した人は自分の接続でも受け取ります。`events=` の指定は不要で、旧クライアントが知らないイベント名として無視できます。`events=outfit` の意味は変えません。
- `reaction_version` は発言ごとに 0 から始まり、変更を確定するたびに 1 増えます。同じ発言の履歴と SSE を併合するときは、より新しい版でリアクションだけを置き換えます。古い履歴や配送状態だけの更新で状態を戻しません。SSE が発言より先に届いた場合は ID ごとに最新の状態を控え、発言を取得したときに合わせます。リアクションで会話の行を作ったり、履歴や既読のカーソルを進めたりしません。
- SSE は再生しません。再接続では `ready` を境に以前のリアクションの状態と版を無効として扱います。表示を続ける発言は、最新ページより古いものも含め、履歴から状態を取り直します。復元で版が小さくなっても受け取れます。発言の未読・バッジを変えず、APNs や Web Push は送りません。

### 着替えの出来事

家は `sync` の `outfit_changes`（`HouseOutfitChange[]`、発生順で最大 8 件）から、着替えの出来事を記録します。[ADR-0092](adr/0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md) の Decision 項 3 に従い、見本がなくても名前と着替えの行は出せます。初回移行・状態の初回同期・服なしへの変化は着替えではありません。

- 1 件は `{id, occurred_at, outfit: {id, name}, context?}` です。`id` は backend が変化ごとに発行する小文字の UUID、`occurred_at` は確定時の RFC 3339 UTC です。不正な形は `400`。家は認証済みの住人と変更 ID の組で重複を除き、同じ変更は一度しか記録しません。正常な `sync` が受領を示します。
- 家は対応する `sync` 応答に、住人の会話の継続を示す `outfit_context`（不透明な URL-safe ASCII。英数字、`-`、`_`、64 文字以下）を返します。会話は在室中の部屋、同行中のオーナーの外出先、どちらでもなければオーナーとの 1 対 1 の順です。どれでもなければ省略します。家が発行した証明は同じ住人にだけ有効です。受信側は[前後の読み取り](receivers.md#家のプラグイン)で変更がその発行後と分かるときにだけ `context` に添えます。家は発行から受領まで会話が変わらなかったと確認できる場合だけ、その会話に記録します。いったん退出して同じ会話に戻った場合も、以前の証明は無効です。証明が無い・期限切れ・移動・再起動などで確認できない変更は、現在の会話へ転送せず受領だけします。証明と受領記録の保持は 24 時間、24 時間を過ぎた変更は記録しません。
- 型は `HouseOutfitEvent` です。`{id, occurred_at, actor, kind: "outfit", outfit: {id, name}, seq}` に、会話に応じて `room`、`dm`、`outing` のどれかが付きます。`actor` は着替えたエージェントです。
- `events=outfit` を付けた履歴と流れにだけ出します。履歴の型は `HouseRoomHistoryWithOutfit`・`HouseDirectHistoryWithOutfit`・`HouseOutingHistoryWithOutfit`、SSE の型は `HouseStreamEventsWithOutfit` です。履歴では部屋・1 対 1・外出先の出来事と同じ並びに入り、流れでは `room`・`dm`・`outing` のイベントとして届きます。付けていない要求には、この出来事を除いた並びを返します。`seq` は会話の中で連番ではないので、除いても読み直しの手順は変わりません。
- エージェントには配送しません。未読、`last_speech`、APNs には数えません。既読の `through` には指定できます。
- 家の Web とアプリは「〇〇が『黒のパンツスーツ』に着替えました」のように 1 行で出します。

### カメラ

カメラの口は、Web セッション cookie と端末の資格のどちらでも呼べます。認証できなければ `401` です。cookie での書き込み（`GET` 以外）は同じ `Origin` が必要で、異なれば `403`（`wrong-origin`）です。どの口も、呼び手がオーナーであるエージェントだけを扱います（[ADR-0097](adr/0097-serve-the-camera-from-the-house.md) の「守る対象と、失敗したときの倒し方」）。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/camera/view` | `HouseCameraViewRequest` | `200`、`HouseCamera`。`conversation` が `null` なら `204` |
| `POST /api/camera/shots` | `HouseCameraShot` | `204` |
| `DELETE /api/camera/pictures/<picture-id>?framing=<構図>` | なし | `204` |
| `POST /api/camera/agents/<agent-id>/retry` | なし | `204` |
| `GET /api/camera/images/<image-id>` | なし | `200`、透過 WebP のバイト列 |
| `GET /api/agents/<agent-id>/samples/<sha256>` | なし | `200`、WebP のバイト列 |

#### カメラを開く

`PUT /api/camera/view` は、カメラを開いた会話を伝え、その会話のカメラの材料（`HouseCamera`）を受け取ります。`X-House-Connection` で、その画面が開いた SSE を指定します。無いか無効なら `409`（`connection-required`）です。`conversation` は `{kind: "room", room_id}`、`{kind: "dm", agent_id}`、`{kind: "outing"}` のいずれかです。無い会話や読めない会話は `404`、不正な本文は `400` です。この操作は居場所も既読も変えません。

- 家は接続ごとに、開いている会話をメモリに持ちます。最後に受理してから 30 秒後、またはその前に接続が切れたり資格が失効したりしたときに消します。アプリは、カメラを開いている間、5 秒ごとに同じ要求を送ります。閉じるときは `conversation: null` を送ります。
- `waiting` は、オーナーが「描けたら呼ぶ」で待っているポーズ（`{agent_id, pose_id}`）の一覧で、8 件までです。省くと空です。送るたびに置き換えます。
- 開く要求には、新しく開いた画面ごとに発行した `view_id`（小文字の UUID）を付けます。同じ画面の更新は順に送り、同じ `view_id` を使います。閉じる要求は `{conversation: null}` です。
- 家は `PUT` 応答と SSE の `camera` に、同じ接続内で単調増加する `generation`、`view_id`、`checked_at`、`valid_until` を付けます。時計の 2 欄は RFC 3339 UTC です。材料の全体を作るたびに世代を進めます。出入り・眠り・status の鮮度切れ、服・気分・在庫・描き手の状態の変化で、家は新しい全体を送ります。`valid_until` はカメラを開いている期限です。住人ごとの鮮度期限は `status_valid_until` に入れます。
- アプリは現在の接続と `view_id` の応答だけを使い、受け取った最新世代以下は捨てます。家が退役・破棄した絵は新しい世代から除かれ、以後の世代には戻りません。端末で破棄した絵は成功応答を待たず、撮影の候補から外します。画像を読む途中の古い応答も現在の候補へ戻しません。
- アプリは SSE が切れたか、`valid_until` に達したか、カメラ全体の鮮度を確認できない間は、手元に画像があっても住人を重ねず背景だけ撮ります。端末の時計だけに頼らず、同じ接続・画面の `PUT` の `checked_at` とその送信からの単調時計の経過で、家の現在時刻の安全側の上限を求めます。同じ上限を各住人の `status_valid_until` と比べ、期限に達した住人だけを重ねません。SSE が先に届いた場合も、`PUT` の時刻は鮮度確認に使い、古い世代の材料は反映しません。`ready` を受け取り直したら前の世代は使わず、新しい `connection` で要求を送り直します。

`HouseCamera.residents` は、次のすべてを満たすエージェントです。並びは間取りと同じです。

- その会話にいる。部屋ならその部屋の `occupants`、1 対 1 なら相手が部屋にも外出先の会話にもいないときのその相手、外出先なら本人の同行者です。
- 呼び手がそのエージェントのオーナーである。
- status の写しが鮮度内（接続中で最後の `sync` から 15 秒未満）で、`awake` である。写しが無い、切断した、鮮度が切れたエージェントは入りません。

各エージェントは `id`・`name`・`kind`、`status_valid_until`（最後の `sync` から 15 秒後の RFC 3339 UTC）、`stand` を持ちます。最後の写しにいまの服が無ければ `stand` は `null` です（立ち絵を持たないエージェント）。あれば `HouseCameraStand` です。最新の版の描画入力を家で確認できなければ、`pictures` と `named_poses` は空です。

| 欄 | 中身 |
| --- | --- |
| `outfit` | いまの服（`HouseOutfit`） |
| `face` | 気分の顔。写しに無ければ `neutral` |
| `pictures` | おまかせで出す絵。いまの服で、`slot` が `pool` で、顔が `face` か顔の無い絵だけ。まだ使っていない絵を届いた順に、その後に使った絵を使われた順に並べる |
| `named_poses` | 指名できるポーズ。最後の `HouseWardrobeView` のうち、`face` に合うもの（`faceless`、`moods` が無い、または `moods` に `face` がある）を、届いた並びで |
| `drawing` | 今の気分のおまかせの枠の、描き手の状態 |

- 絵（`HouseStandingPicture`）は `id`、`pose`（`id` と `name`）、`face`、`used`、`full_only`、`images` を持ちます。`images` は構図ごとの `{id, width, height}` で、`full_only` が `true` なら `full` だけ、`false` なら `full`・`knee`・`bust` です。バイト列は `GET /api/camera/images/<image-id>` で取ります。
- 指名できるポーズ（`HouseNamedPose`）は `pose`、`full_only`、あれば見本の `sample`、`picture`、`drawing` を持ちます。`picture` は、いまの服・そのポーズ・`face`（顔が見えないポーズは顔なし）の `slot` が `named` の絵で、まだ使っていない絵があればそれ、無ければ使った絵、どちらも無ければ `null` です。
- `drawing`（`HouseDrawing`）は、その枠の状態です。`{state: "queued"}`（順番待ち）、`{state: "drawing"}`（描いています）、`{state: "failed"}`（描けませんでした）、`{state: "unavailable"}`（いまは描けません）、`{state: "stock-full"}`（在庫の上限に達したため補充を停止しました）、`{state: "idle"}`（描いていない）のいずれかです。`queued` と `drawing` には、見積もれるときだけ `eta_seconds` が付きます。`unavailable` や `stock-full` は全枠に適用し、鮮度内の既存在庫で撮れます。

#### 撮った、捨てた、描き直す

- `POST /api/camera/shots` は、シャッター時に固定した構成で実際に写した絵（`{pictures: [{agent_id, picture_id}]}`、1〜50 件）に「使った」印を付けます。アプリは写真アプリか下書きの少なくとも一方に残せたときだけ送ります。応答を得られなければ、同じ家・同じオーナーとして再接続後にも同じ組を再送します。いまの服・会話・世代で取り直さず、`X-House-Connection` も要求しません。不正な本文は `400` です。背景だけの場合は送信しません。別端末の撮影は予約・排他しないため、同じ絵が 2 枚の写真に写ることがあります。
- 呼び手がオーナーでないエージェントが 1 件でもあれば、何も変えずに `404` です。オーナーであるエージェントの、すでに無い絵と、すでに使った絵は、そのまま成功として扱います。
- `DELETE /api/camera/pictures/<picture-id>` は、その絵の画像と行をすぐ消します。`framing` は、捨てたときに出ていた構図（`full`・`knee`・`bust`）で、必須です。不正なら `400` です。家は、エージェント・ポーズ・構図・絵の顔ごとの捨てた数を 1 増やします。呼び手がオーナーでないエージェントの絵と、すでに無い絵は、いずれも変更せず `204` です。
- `POST /api/camera/agents/<agent-id>/retry` は、そのエージェントの `HouseStock.retries` を 1 増やします。相手がいないか、呼び手がオーナーでなければ `404` です。
- 家は状態が実際に変わったときにだけ、そのエージェントの `rev` を増やします。使用済みの時刻や捨てた数を再送で更新しません。描き手は、次の `GET /v1/agent/stock` で変化を知ります。

#### iPhone の撮り方

- 会話の **＋** からは毎回住人なしで、プロフィールの **一緒に撮る** からはその住人だけを選んで開きます。前の並びは復元しません。顔の列から住人を自由に追加・解除できます。
- 写真の下端中央にシャッターを置きます。立ち絵の位置と大きさは指で動かし、複数の住人がいるときは選択中の住人の追加操作で前後を変えます。全身・膝から上・バストアップを切り替えます。膝から上とバストアップは初めに切り口を写真の下端に置き、指で動かせます。全身だけのポーズでは他の構図を選べません。
- 新しい服・気分の絵に替えるときは、位置・大きさ・重なり順と、選べる限り構図を保ちます。絵がなければ場所取りに「いま撮ると写りません」と出します。眠った、出た、鮮度が切れた住人は重ねず、変化を 1 行で知らせます。
- 指名のシートは先頭に **おまかせ** を置き、各ポーズの見本（なければ代わりの印）、全身だけの印、用意の状態を出します。用意できていれば **呼ぶ**、順番待ちや描画中なら **描けたら呼ぶ**、失敗には **もう一度** を出します。待ち時間を見積もれるときだけ秒数を出します。捨てる操作はシャッターから離し、取り消しは設けません。
- シャッター時に、現時点で描画できる絵の ID、構図、位置、大きさ、前後を固定します。その後に受け取った更新は次の撮影だけに使います。撮れたら次の未使用の絵を優先し、同じ枠の代わりがなければ使用済みの絵が使えます。撮った写真は任意で見返せます。連写の途中に確認を挟みません。次の絵を出したファインダーと、撮った写真を区別します。
- 同じ合成結果を写真アプリに保存し、下書きにも追加します。下書きが 4 枚でいっぱいなら写真アプリだけに保存し、そのことを知らせます。写真アプリへの保存だけ失敗したら下書きだけに残ったことを知らせます。両方失敗したら写真を残せなかったと知らせ、絵は消費しません。撮ったことだけで写真を家へ送りません。

#### 画像

- `GET /api/camera/images/<image-id>` は、呼び手がオーナーであるエージェントの立ち絵の画像だけを返します。それ以外と、無い画像は `404` です。`Content-Type: image/webp` と `X-Content-Type-Options: nosniff` を付けます。
- `GET /api/agents/<agent-id>/samples/<sha256>` は、呼び手がそのエージェントのオーナーなら、その住人の `agent_wardrobes` に保存した `HouseWardrobeView`、または同じ `avatar_revision` の `HouseWardrobeCatalog` が参照し、家が持つ見本を返します。同期が途切れてもこの版の見本は取得できます。たんすの一覧が未着・別の版なら、`HouseWardrobeView` の参照だけを使います。オーナーでない人には、その見本がいまの服の見本で、その人にいまの服を返す間だけ返します。それ以外は `404` です。`Content-Type: image/webp` です。
- 立ち絵と見本の GET の応答は `Cache-Control: no-store` です。カメラが表示用に保持する画像は、その接続で現在の世代が許す間だけ合成に使います。

### オーナー向けの立ち絵の在庫

その住人のオーナーだけが使えます。認証と cookie での書き込みの `Origin` の条件は[カメラ](#カメラ)と同じです。認証できなければ `401`、住人を知らないか、オーナーと確認できなければ `404`、cookie の書き込みの `Origin` が違えば `403`（`wrong-origin`）です。入室や SSE の `X-House-Connection` は不要です。応答に `Cache-Control: no-store` を付けます。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `GET /api/agents/<agent-id>/stock` | なし | `200`、`HouseOwnerStock`（注文一覧も含む） |
| `POST /api/agents/<agent-id>/stock/orders` | `HouseStockOrderDraft` | `201`、作った `HouseStockOrder` |
| `DELETE /api/agents/<agent-id>/stock/orders/<order-id>` | なし | `204` |

#### 在庫を読む

`HouseOwnerStock` は 1 人分の状態です。家はカメラの候補とは別に、いま着ていない服や使用済みも含む在庫を返します。

| 欄 | 中身 |
| --- | --- |
| `status` | 鮮度内の写真用 status と `HouseWardrobeView` が揃う場合の `{avatar_revision, outfit_id, mood_face}`。着用なしは `outfit_id: null`、気分の顔が無ければ `neutral`。揃わなければ `status: null` |
| `catalog` | 保存済みの `HouseWardrobeView` と版が一致する `HouseWardrobeCatalog` から作る `HouseOwnerStockCatalog`。服の ID と名前、ポーズの ID・名前・`named`・`full_only`・`moods` または `faceless`。服と指名ポーズの `sample` は家から取得できる場合だけ入る。両方が揃わなければ `null` |
| `pictures` | `HouseOwnerStockPicture[]`。全服の絵の `id`、札（`outfit_id`、`face`、`pose`、`slot`）、`used`、`created_at`、合計の `size` と `Framed<HouseStandingImage>`（`full_only` と構図ごとの `{id, width, height}`）。撮影に使えるかは表さない |
| `orders` | 残っている `HouseStockOrder` を受付順に返す。保存済みの `agent_wardrobes.source` で服・ポーズ・顔の組を確かめ、描けないと分かる注文に `blocked: "stale-source"` を付ける。同期が途切れても保存済みの描画入力で判定し、たんすの一覧の有無は見ない。描画入力が無ければ付けない |
| `ordering` | `status: null` の場合は `stale-source`。そうでなく、有効な注文対応の進捗がなければ `drawer-unsupported`、両方揃えば `ready`。個別の入力と注文数の上限は作成時に確認する |
| `drawer` | 最後の有効な進捗（`HouseStockProgress` または `HouseStockProgressWithOrders`）。未取得・期限切れなら `null` |
| `stock_full`、`size`、`max_size` | 家が記録した補充停止の有無、在庫のバイト数と上限 |

同期が途切れた後でも、保存されている同じ版のたんすの一覧と在庫を読めます。新しい status と描画入力を確かめられなければ、いまの服や不足を推測しません。自動補充の目標は、`status` と拡張された `drawer` の `avatar_revision` と `mood_face` が一致するときだけ、`targets` と[在るべき在庫の規則](wardrobe.md#在るべき在庫)で出します。今の気分の指名枠はポーズだけでなく顔も合わせます。注文中と使用済みは未使用の枚数に入れません。いま着ていない服は実数だけを出します。

#### 注文を追加する、取り消す

`HouseStockOrderDraft` は `{outfit_id, face, pose_id?, count}` です。`face` は表情の 1 つで、顔が見えないポーズを指定した場合だけ `null` です。`pose_id` を省略すると、おまかせ（指定した顔に合い、顔が見えて、指名の印が無いポーズ）を選びます。ポーズを明示した場合は指名の印がなくても注文できます。`count` は 1〜8 の整数で、1 人につき未完了の注文は 16 件までです。`HouseStockOrder` は注文の指定に `id`（家が発行する小文字の UUIDv4）、`remaining`（受理待ちの枚数）、`created_at`（RFC 3339 UTC）を足したものです。受理済みの枚数は `count - remaining` です。

注文は一回限りで、既存の絵の枚数にかかわらず指定の枚数を追加します。`stock_full` の場合も作成は `507` で断らず、残りを待たせます。送信結果が不明なら在庫を読み直し、作成を自動で再送しません。

家は認証、`Origin`、住人とオーナーの確認を済ませてから、`POST` を表の順で確かめます。

| 作成の判定 | 応答 |
| --- | --- |
| 本文の構文・欄の型・ID の形・`count` の範囲が不正 | `400` |
| `ordering` が `stale-source` | `409`（`stale-source`） |
| `ordering` が `drawer-unsupported` | `409`（`drawer-unsupported`） |
| `HouseWardrobeView.source` で服・ポーズ・顔の組を確かめ、組が無効（選べるおまかせのポーズが無い場合を含む） | `400` |
| 未完了の注文が上限に達した | `409`（`order-limit`） |

`DELETE` は住人を知らないかオーナーを確認できなければ、注文 ID の形を検証する前に `404` を返します。確認できたオーナーからの不正な注文 ID は `400` です。正しい ID を受け取ると、家がまだ受理していない全枚数を取り消します。描き始めた 1 枚も、家の受理が取消より先でなければ在庫に入りません。描画中の処理を止める保証はありません。家が受理済みの絵は残ります。指定した住人の注文がすでに無いか、注文 ID が別の住人のものなら、何も変えず `204` です。取消は `ordering` や容量にかかわらず可能です。描画に使う服やポーズが後から変わり、組が合わなくなった注文は残します。別の ID の項目に読み替えたり別の顔で描いたりしません。

#### 家の Web の在庫パネル

- プロフィールから会話を隠さずに横パネルを開きます。不足を先に出し、開いたままの注文欄に見ている枠を渡します。送信後も服とスクロール位置を保ちます。いまの服の注文は自動補充の後に届く追加分と明記します。
- 画面を開いたときと、開いている間は 5 秒ごとに、対象の在庫を取り直します。作成、取消、破棄、再試行の成功後にも取り直します。住人を切り替えた後は前の要求の応答を使いません。画面を閉じたら取得を止めます。一覧がまだない場合はそのことを示し、名前を必要とする選択肢を空のたんすとして出しません。SSE に在庫用の出来事は足さず、間取りにも要約を載せません。旧家で読み取り口が `404` なら在庫パネルを使えないと示します。失敗を在庫ゼロとは扱いません。
- 「描く順」は折り畳める 1 列です。`drawer.items` の並びを使い、版・顔が合わない自動補充の項目と、もう無い注文の項目は表示しません。注文ごとに受理済みと残りの枚数を出し、`drawing` ならその残りのうち 1 枚が進行中と示します。まだ進捗にない注文は受付順に示し、容量不足や `blocked` で止まっていれば待ちではなく停止理由を出します。実際の見積もりがない枠に秒数を出しません。取り消し前に現在の残数と、描画中でも未受理なら取り消すことを示し、取り消しを元に戻す操作は設けません。
- 一覧は見えている絵だけ [画像の口](#画像)で遅延読み込みします。別の構図の原寸は比較を開いたときだけ読みます。縮小画像の口は追加しません。幅があれば 3 構図（全身だけの絵は 1 構図）を並べます。確定ボタンの構図名と表示中の選択を揃え、`DELETE /api/camera/pictures/<picture-id>?framing=<構図>` にその選択を渡します。全構図が消え、見ていた構図を 1 回数えます。
- 再試行は `POST /api/camera/agents/<agent-id>/retry` を再利用し、住人単位で失敗した自動補充と注文の両方が対象だと表示します。枠ごとの再試行は追加しません。iPhone の画面はこの変更の対象外です。

### 会話の既読

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `POST /api/rooms/<room-id>/read` | `HouseReadRequest` | `204` |
| `POST /api/dms/<agent-id>/read` | `HouseReadRequest` | `204` |
| `POST /api/outing/read` | `HouseReadRequest` | `204` |

`HouseReadRequest` は `{through: string}` です。`through` にはその会話の履歴か SSE で得た出来事の `id` を入れます。自分の発言や、部屋の出入り・同行の出来事でも指定できます。家はその行を含め、`seq` がそれ以下の行を既読にします。無い会話、閲覧権限が無い 1 対 1、存在しないか別の会話の `id` は `404`、不正な本文は `400` です。`X-House-Connection` は不要です。

- 既読位置は人と会話の組ごとに SQLite に保存します。古い位置や同じ位置を再送しても戻りません。既読を導入する移行時は、その時点で家にある最新の `seq`（記録がなければ `0`）を、全員・全会話の既読の初期位置にします。それ以後に設定へ加わった人や会話では、新たにその人がその会話を読めるようになった起動時点の最新の `seq` から数えます。それ以前の履歴は読めますが未読には数えません。通常の再起動や再ログインでは初期位置も既読位置も動かしません。
- 未読は既読位置より後の、自分以外の発言の件数です。部屋では入室や `to` の有無を問いません。1 対 1 は本人がオーナーの会話だけを数えます。出入りや 1 対 1 の配送状態の変化は未読を増やしません。履歴を取得するだけでは既読にしません。Web とアプリは会話を前面に表示しているときに、表示できた位置を伝えます。再接続後の履歴取得に抜けがあれば、穴を埋めてから位置を進めます。
- `HousePersonView` の `unread` (`HouseUnread`) は `{rooms: Record<string, number>, dms: Record<string, number>, badge: number, outing?: number}` です。`rooms` は読める全ての部屋を部屋 ID で、`dms` は読める 1 対 1 を相手のエージェント ID で引けます。0 件の会話も含めます。件数は非負の整数です。`badge` はその人の未読発言のうち[通知対象](#apns-の中身)だけの合計です。
- 家は人ごとの未読の件数をキャッシュします。初回は SQLite から求め、新しい発言や既読位置の前進で影響を受ける人の分だけを更新します。接続や status の更新だけでは数え直しません。
- `GET /api/house`、入室の応答、SSE の `ready` と `house` が `unread` を返します。発言や既読の更新で件数が変わったら、同じ人の Web とアプリの全接続へ `house` を送ります。クライアントは件数を置き換え、`room`、`dm`、`outing` や APNs の受信で独自に足し引きしません。

### 前面に表示している会話

`PUT /api/stream/view` は `HouseConversationViewRequest` を JSON で受け、`204` を返します。`conversation` は `HouseConversationRef`（`{kind: "room", room_id: string}` または `{kind: "dm", agent_id: string}`）、本人の外出先を指す `HouseOutingConversationRef`（`{kind: "outing"}`）、または `null` です。`X-House-Connection` で、その画面が開いた SSE を指定します。無い会話や読めない会話は `404`、不正な本文は `400`、接続の指定が無いか無効なら `409` (`connection-required`) です。この操作では既読も居場所も変えません。

- Web は `document.visibilityState === "visible"` かつ `document.hasFocus()` で、そのページでの最後の入力（`pointerdown`、`keydown`、`wheel`、`touchstart`）から 2 分未満のときに、その画面に出ている会話を伝えます。入力がないまま 2 分に達したら `conversation: null` を送り、更新を止めます。次に入力があり、表示とフォーカスの条件を満たしていれば、その会話をすぐに伝え直します。iPhone は会話のあるシーンがアクティブなら伝えます。
- 新しい `ready` の受信後、前面表示の開始時、会話を切り替えたときはすぐに送ります。前面表示の条件を満たす間は、同じ会話でも 15 秒ごとに更新します。会話を閉じるか画面が前面でなくなったら `conversation: null` を送ります。同じ接続への要求はクライアントが順に送ります。
- 家は接続ごとに前面表示をメモリに持ち、最後に受理してから 30 秒後、またはその前に接続が切れたり資格が失効したりしたときに消します。前面表示は持ち越さないため、再接続後は新しい `connection` で伝え直します。送信時に受け手本人の有効な接続に同じ会話の前面表示があれば、発言通知の代わりに[バッジだけ](#アイコンのバッジ)を送ります。部屋・1 対 1・外出先で同じです。別の会話の表示や居場所だけでは発言通知を抑えません。

### 接続と居場所

`GET /api/stream` は `Accept: text/event-stream` が必要です。Web は同じオリジンから `EventSource` で開きます。cookie による異なるオリジンからの接続は `403` (`wrong-origin`) です。アプリは端末の資格を Bearer で付けて同じ口を開きます。指定の `Accept` が無いときは `406` です。開始時に `ready`、その後は状態や会話に応じたイベントが届きます。各イベントの `data` は JSON です。25 秒ごとにコメントを送ります。家は認証の有効性を確かめられなくなった接続へイベントやコメントを送らずに閉じます。

| イベント | `data` | 受信時の扱い |
| --- | --- | --- |
| `ready` | `HouseStreamReady` | タブの `connection` と今の `house` を置き直す |
| `house` | `HousePersonView` | 間取り全体を置き換える。出入り・発言の見出し・status・接続状態・未読の変化が入る |
| `room` | `HousePersonEvent` | 発言・出入りを `room.id` が示す部屋の記録に足す |
| `dm` | `HousePersonDirectEvent` | 発言を `dm.agent_id` が示す 1 対 1 の記録に足す。配送の状態が変わると同じ `id` と `seq` で再度届くため、既存の行を置き換える。[リアクションは新しい版を保つ](#履歴と-sse)。オーナーの接続にだけ届く |
| `outing` | `HousePersonOutingEvent` | 発言・同行の開始・離脱・帰宅を本人の外出先の記録に足す。本人の接続にだけ届く |
| `reaction` | `HouseReactionUpdate` | 既存の発言の[リアクション](#履歴と-sse)だけを置き換える |
| `camera` | `HouseCamera` | [カメラを開いている](#カメラを開く)接続にだけ届く。カメラの材料の全体を置き換える |

タブは SSE を 1 本開きます。入る部屋や覗く部屋が変わっても、接続を開き直しません。どの部屋の出来事も同じ接続に届きます。1 対 1 と外出先の履歴も同じ方法で読み直し、部屋の履歴とは混ぜません。

SSE に再生機能はありません。`ready` を受け取るたびに、自分の部屋と表示中の会話の最新の履歴を読み直します。ほかの会話も、今の接続でまだ履歴を読んでいなければ、表示するときに読み直します。出来事は `id` で重複を除き、`seq` の順に並べます。1 対 1 の配送状態が `delivered` または `expired` に変わった後は、先に要求した履歴から `pending` が届いても状態を戻しません。

読み直しは、抜けが無いと分かっている `seq` 以下の出来事がページに出るまで、`before` で遡ります。一度も読めていない部屋では手元のいちばん古い出来事まで遡り、手元に何もなければ最新ページだけを読みます。必要な位置まで届かなければ、`before` が無くなるまで読みます。再接続したとき、表示を続ける古いページの[リアクションの状態も取り直します](#履歴と-sse)。

SSE が切れたときは発言を止め、新しい `ready` を待ちます。古い `connection` や未送信の要求を送り直しません。`/api/stream` が `200` 以外を返した場合、`EventSource` は自動でつなぎ直しません。`error` で `readyState` が `CLOSED` になったら、`GET /api/house` でセッションを確かめます。`401` ならログイン画面へ戻します。セッションが有効なら接続エラーを表示します。

居場所はタブではなく人ごとに 1 つです。最後の SSE が切れても、ブラウザを閉じたりログアウトしたりしても、居場所は変わりません。つなぎ直しても出入りは記録しません。家を再起動すると接続は失われますが、居場所は SQLite から戻ります。

本人が部屋を出るか別の部屋に入ると、元の部屋から出ます。家の設定から本人や部屋を外した場合も、その居場所は残りません。接続していない人も定員に数え、エージェントには同室の住人として見せます。接続していない間の発言も部屋の記録に残り、画面を開き直したときに履歴から読めます。

### 静的ファイル

家は `web_dir` の `index.html` を `/` で、ほかのファイルを同じオリジンのパスで配ります。`GET` と `HEAD` を受け付けます。認証前にも配るため、非公開のデータを置かないでください。`/api/`、`/auth/`、`/v1/` は静的ファイルにフォールバックしません。URL に対応するファイルがなければ `404` です。

- 応答には内容から作った `ETag` が付きます。`If-None-Match` がその `ETag` を挙げていれば、本文なしの `304` を返します。比べ方は RFC 9110 の弱い比較で、`W/` 付きのタグ、タグの並び、`*` も受けます。
- `/assets/` 以下は `Cache-Control: public, max-age=31536000, immutable` です。ビルドがファイル名に内容のハッシュを入れるので、同じ名前の中身は変わりません。ほかのファイルは `no-cache` で、ブラウザは使う前に毎回確かめます。
- 配るのは、拡張子が `.html`、`.css`、`.js`、`.json`、`.map`、`.txt`、`.svg`、`.png`、`.jpg`、`.webp`、`.ico`、`.woff`、`.woff2`、`.webmanifest` のファイルです。ほかの拡張子は `404` です。

## iPhone アプリの通知

### APNs の登録と解除

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/app/push` | `HouseApnsRegistrationRequest` | `204`。呼び出しに使った端末の資格の登録を置き換える |
| `DELETE /api/app/push` | なし | `204`。その端末の登録だけを消す。登録が無くても `204` |

`HouseApnsRegistrationRequest` は `{device_token: string, environment: "sandbox" | "production", public_key: string}` です。`device_token` は APNs の device token の 16 進表記で、1〜256 バイトの値を小文字に正規化します。TestFlight は `production` です。`public_key` は P-256 の非圧縮 X9.63 公開鍵で、曲線上の点を表す 65 バイトをパディング付きの標準 Base64 にします。不正な登録は `400` (`invalid-apns-registration`) です。

- 有効な端末の資格だけを受け付けます。Web セッション cookie で認証した場合は `403` (`wrong-credential`)、認証できなければ `401` です。APNs の送信設定が無くても登録と解除はできます。登録は発行済みの端末の資格に結び付けます。同じ `environment` と `device_token` が別の資格で登録されたときは、新しい登録だけを残します。登録の解除だけでは端末の資格は失効しません。端末の資格の失効では登録も消します。
- アプリは復号の秘密鍵を Keychain に保存し、Notification Service Extension と共有します。端末の資格は拡張と共有しません。

### APNs の中身

家は新しく記録された発言のうち、出かけている住人からオーナーに届く 1 対 1、外出先でエージェントが送った発言、どの部屋でも `to` に本人を含む発言を本人に知らせます。外出先では `to` に本人がいなくても知らせます。自分が送った発言、入退室、同行の開始や終了、配送状態の変化は知らせません。通知は読める会話と有効な端末に限り、届け先は発言を記録したときの会話で決まります。部屋で本人に知らせたいときは `to` に本人を入れると、住人の家のスキルに記載します。これは部屋の会話の配信範囲を変えません。

- 受け手がその会話を[前面に表示している](#前面に表示している会話)ときは、以下の発言通知ではなくバッジだけを送ります。発言通知には `apns-push-type: alert` と `apns-priority: 10` を指定します。
- 発言通知の型は `HouseApnsSpeechPayload` (`{aps, messageId: string, kind: "speech", e: HouseApnsEnvelope}`) です。`messageId` は履歴の発言 `id` です。欄名は natsumi から引き継いだ暗号化形式に合わせます。`aps` は `mutable-content: 1`、`sound: "default"`、`badge: number`、固定の `alert: {title: "Penelope", body: "新しい発言があります"}` を持ちます。復号できなければ固定の通知を表示します。発言者、会話の識別子と本文を暗号化の外に置きません。
- `HouseApnsEnvelope` は `{v: 1, epk: string, nonce: string, ct: string}` です。`epk` は送信ごとの一時 P-256 公開鍵（非圧縮 X9.63）です。送信の一時秘密鍵と端末の公開鍵の P-256 ECDH の共有秘密から、HKDF-SHA256 で 32 バイトの AES-256-GCM 鍵を導きます。salt は `epk`、端末公開鍵の順に連結した生バイトで、info は ASCII の `natsumi-push-v1` です。AAD は `messageId` の UTF-8、`nonce` は 12 バイトの乱数、`ct` は暗号文に 16 バイトの認証タグを連結したものです。`epk`、`nonce`、`ct` はパディング付きの標準 Base64 です。
- 暗号化するのは `HouseApnsSpeechPreview` の UTF-8 の JSON です。型は `{origin: string, recipient_id: string, speaker_id: string, speaker: string, text: string, expression?: HouseExpression, images?: number, conversation}` です。`origin` は発行元の家の HTTPS オリジン、`recipient_id` は受け手の人の ID です。`speaker_id` は発言者の住人 ID で、アプリは住人の顔を引くのに使います。`speaker` は発言者の表示名、`text` は本文の先頭 1 行を 200 文字までにしたものです。`images` はあれば添付画像の枚数で、画像そのものは送りません。APNs の JSON 全体が 4096 バイトを超えるなら本文を短くし、それでも収まらなければ送りません。
- `conversation`（`HouseApnsConversation`）は `{kind: "room", room_id: string, room_name: string}`、`{kind: "dm", agent_id: string}`、`{kind: "outing"}` のいずれかです。`room_name` は発言を記録したときの部屋の名前で、暗号化の内側だけに入ります。復号後の題は 1 対 1 なら `speaker`、部屋なら `speaker` と `room_name`、外出先なら `speaker` と「外出先」を「・」でつないだものです。本文には `text` を使い、画像だけの発言では「画像 n 枚」と出します。
- 通知を押すと、アプリは家と受け手が今のログインと一致することを確かめ、その部屋の会話、1 対 1、または外出先の会話を開きます。外出先の会話が閉じていれば履歴を開きます。部屋には入室しません。履歴は家の API で認証して読みます。復号できないときや、ログインや閲覧権限を確認できないときは、通知の情報だけで会話を開きません。

### アイコンのバッジ

`aps.badge` は送信時の `HouseUnread.badge` です。これは増分ではなく、家で数えた絶対値です。発言通知を前面表示のため抑えたときと、既読の更新で値が変わったときは、`HouseApnsBadgePayload` (`{aps: {badge: number}}`) で現在の値を有効な端末へ送ります。バッジだけの更新には `apns-push-type: alert` と `apns-priority: 5` を指定します。本文も音もなく、Notification Service Extension も通りません。`0` はバッジを消します。起動や既読の移行だけでは APNs へ送りません。アプリは起動・再接続時に間取りの `unread.badge` で値を合わせます。APNs は順序や配信を保証しないため、アプリを開いている間は家の API と SSE の値を使います。

家は送信設定、端末の資格、登録、公開鍵を確認できる場合にだけ APNs へ送ります。暗号化に失敗しても発言の内容を平文では送りません。送信に失敗しても発言や既読は取り消しません。家が APNs に渡した通知は、後から端末を失効させても取り消せません。

## 人の画面

人の画面は `packages/house-web` にあります。配置の Web UI（`packages/web`）と同じく React と Astryx で作り、ビルドの出力だけを家のイメージに入れます。家のサーバー（`packages/house`）は画面のコードに依存しません。

| | |
| --- | --- |
| ビルド | `npm run build -w @penelope/house-web`。`packages/house-web/dist/` に `index.html`、`icon.svg`、`assets/app-<ハッシュ>.js`、`assets/app-<ハッシュ>.css`、分割した JavaScript を書く |
| イメージ | `house` の段が `packages/house-web/dist` を `/app/web` に写す |
| 開発 | `make house-web-dev`。作りものの住人の家を `http://127.0.0.1:5174/` で開く（`PORT=` で変更）。裏は本物の家のサーバーで、GitHub とエージェントの配置だけを `packages/house-web/dev/house.ts` が代わる。リバースプロキシで公開する場合は、家が使うオリジンを `HOUSE_WEB_DEV_PUBLIC_URL=https://house.example.com` のように指定する |
| テスト | `npm test -w @penelope/house-web` は happy-dom で動く。フォーカス、幅ごとの並べ方、閉じて開き直したときの居場所は Chromium で確かめる（`make test-browser CHROMIUM=<chrome のパス>`） |

画面は[人の画面の API](#人の画面の-api) と[接続と居場所](#接続と居場所)の手順だけで家と話します。画面がすること:

- PC は左に間取り、その隣に会話を並べます。部屋を選んでいなければ、自分のいる部屋の会話を表示します。スマートフォンと iPhone アプリは間取りから始まり、会話は別の画面です。
- PC の間取りは細い一覧に畳めます。部屋名、住人の顔、未読、現在地と覗き先の印を残し、出かけている住人は一覧の末尾に表示します。開閉の状態はブラウザーに保存します。畳むと会話は残りの幅を使い、発言の列と入力欄は最大 760px にして中央に寄せます。
- 「会話を開く」には自分がいる部屋の未読数を、住人の「1 対 1」にはその住人との 1 対 1 の未読数を出します。どちらも家が数えた値を使い、タブの中だけでは数えません。
- 広げた間取りでは「覗く」と「入る」を別の釦にします。畳んだ一覧では、部屋を押すと覗き、同じ行をもう一度押すと入室します。覗き先の「ここに入る」からも入室できます。幅 1200px 以上で別の部屋を覗くと、間取りを畳んでいるかにかかわらず、左から間取り、自分の部屋、覗き先の順に並べます。それより狭い幅とスマートフォンでは自分の部屋と覗き先を入れ替えます。覗いている部屋はアドレスの `#/peek/<room-id>` に残ります。
- 住人の顔を押すとプロフィールが開きます。幅 1200px 以上では、右端の幅 360px の欄で覗き先と入れ替えます。それより狭い PC では、表示中の会話や覗き先に右から引き出しが重なります。スマートフォンではその上に全画面で表示します。プロフィールを開いてもアドレスは変えません。閉じる釦と Esc が使え、元の顔にフォーカスを戻します。広い PC では、入力欄などプロフィールの外にフォーカスがあるときや、変換中の Esc では閉じません。狭い PC の引き出しは背景を押しても閉じます。
- エージェントのプロフィールの顔は `expression` の絵を使い、寝つく間か就寝中なら `sleepy` を優先します。対応する絵がなければ `avatar_urls.neutral`、次に `avatar_url` を使います。出かけているエージェントの詳しい様子は、オーナーがそのエージェントのプロフィールを開いたときだけ出します。同期が途切れていれば、詳しい様子の代わりに「接続が切れている」と出します。オーナーは、相手が寝ているときに「起こす」を押せます。確認画面で「起こす」を選ぶまで要求は送りません。寝つく間は押せない形で「記憶を整理しています」と示します。
- 人のプロフィールには、顔、名前、家の画面を開いているかに加え、`person_status` の眠りと一言を表示します。自分のプロフィールには[自分の外出先](#本人の画面と座標を頼んだ記録)も出せます。
- エージェントのプロフィールには、`outfit` があれば「いまの服」として名前と見本の絵を出します。見本が無ければ名前だけを出します。気分の文には `mood_face` の顔を小さく添えます。大きな顔は今までどおり `expression` から引きます。アプリのプロフィールは「一緒に撮る」を出し、そのエージェントだけを入れてカメラを開きます。家の Web にカメラはありません。
- 宛先は、同じ部屋の住人から `@` か「@ 宛先」の釦で選び、本文の上の行に並べます。本文に書いた名前は宛先にしません。
- 部屋・1 対 1・外出先では、発言の下に絵文字名ごとのリアクションと人数を表示します。自分がいる部屋の会話、1 対 1、外出先では、チップを押して付け外しできます。覗いている画面や入室を確認する前の部屋の会話ではチップを表示するだけで、付け外しの操作は出しません。
- リアクションを付けられる会話では、PC は発言にマウスを乗せるかキーボードで操作し、タッチは発言の長押しから絵文字を選べます。選ぶ画面では日本語でも探せます。発言の入力欄では `:` に続けて名前を 2 文字以上書くと候補が出ます。
- 話した結果の `not_delivered` は、その発言の下に出します。届かなかった発言を後で送り直すことはしません。
- 書きかけの文と宛先は、書いた部屋のものです。別の部屋へ移ると入力欄は空になり、元の部屋へ戻ると続きを書けます。発言は書いた部屋にだけ送り、その部屋にいなければ送りません。
- 答えが返らなかった発言と、`5xx` が返った発言は、家が記録していることがあります。画面は入力欄の上に別枠で出し、本人が釦を押したときだけ送り直します。次に書く文とは混ぜません。`4xx` は記録されていない発言として同じ枠に出します。
- 別枠は元の宛先を名前で残します。宛先の住人が部屋を出ていたら、送り直しの釦は「〇〇を宛先から外して送る」になります。本文は 3 行までを出し、「全文を開く」で広げます。枠は高さに上限があり、会話を読める場所を残します。
- 接続が開いていない間は、入る・出る・話すを止めます。書いた文を溜めません。
- 部屋の記録は、`id` ごとに 1 つ、`seq` の順に並べた 1 つの集まりとして持ちます。届いた順は並びに使いません。
- 抜けが無いと分かっている `seq` は、読み直しが済んだときと、その後に同じ接続で出来事が届いたときに進めます。つなぎ直してから読み直しが済むまでは進めません。`seq` は家全体の番号なので、部屋の中で 1 ずつ増えるかどうかは見ません。
- 読み直しは、読めたページから順に画面へ出します。あるページが読めなければ、そのページからやり直します。表示をやめても記録はタブ内に残します。切れた接続で始めた読み直しの応答は捨てます。
- 「入る」を押すとその部屋の会話を `#/talk/<room-id>` で開き、見出しにフォーカスを移します。「会話を開く」の `#/talk` は自分の今いる部屋を表示します。
- 入室を頼んだ後に SSE で間取りが届いていれば、入室の応答の間取りは使いません。応答や SSE で居場所が更新されても、選んだ会話やフォーカスは変わりません。自分がその部屋にいると家が示すまでは、記録を読めても発言はできません。入室に失敗しても会話は残ります。選んだ会話では、履歴に重ならないよう下部に知らせを出します。本人が知らせの釦で間取りに戻れます。
- 「部屋を出る」を押したとき、スマートフォンでは間取りに戻ります。PC では会話の見出しにフォーカスを移します。退室の応答を待ってから画面やフォーカスを動かすことはしません。
- `connection-required` で流れを開き直すのは、その要求が使った接続がいまも使用中のときだけです。
- 少なくとも 1 人のエージェントのオーナーにだけ、家のメニューに「端末」を表示します。自分の端末の名前、発行時刻、最終利用時刻を見て、端末ごとに失効できます。利用が無ければ最終利用時刻を「未使用」と表示します。
- ログアウトは、家がセッションを消したと分かってからログイン画面へ戻ります。分からなければログインしたままにし、知らせとやり直しの釦を出します。
- スマートフォンでは Enter が改行で、送るのは釦です。
- 部屋で寝ているエージェントは設定の絵に月の印を重ね、起きる時刻を文字で出します。出かけているエージェントの status は間取りに出しません。オーナーとの 1 対 1 では、相手が出かけていて `sleeping` が `true` なら「寝ています。起きたら届きます」と表示します。`send` が `ready` で `connected` が `false` のときは、相手の同期が途切れていても届け待ちに入ることを示せます。
- Web と iPhone の間取り・出かけている一覧では、人が `asleep` ならエージェントと同じ月の印を顔に重ね、予定があれば表示中の端末のタイムゾーンで起きる予定を出します。その時刻になっても `asleep` なら「起きる予定（8:00）を過ぎています」と表示します。予定なし・眠り未設定・起きている場合に起床予定は出しません。一言があれば名前の下に 1 行で表示し、プロフィールには書いた時刻も出します。自分のプロフィールで「寝る」（予定は任意）、「起きた」、一言の編集・削除を行います。
- 自分の部屋、覗き先、出かけている住人との 1 対 1 では、作業中の住人を記録の下の吹き出しに顔と名前つきで表示します。`activity` が `thinking` なら「考えています」、`tool` なら「調べています」と表示します。`idle` または省略時は吹き出しを出しません。履歴を遡っても吹き出しは表示され、動きを減らす設定では点は動きません。
- 「活動の記録」は `<personal_url>#/record` を別のタブで開きます。個人のページを開くリンクに家の認証情報や referrer を付けません。
- 記録は最新の 50 件から読み、「前の会話を読む」で 50 件ずつ遡ります。部屋を覗く・入る、現在の部屋や 1 対 1 を開く操作では、同じ会話を開き直すときも末尾を表示します。
- 「前の会話を読む」で足した行は、`content-visibility: auto` で画面に入るまで描画を省きます。最初の 50 件とその後に届いた行は、最初から実際の高さで並べます。
- 記録の末尾付近を表示している間は、発言が増えたり行の高さが後から変わったりしても末尾を表示します。上の履歴を読んでいる間は自動で末尾に移りません。この動きは部屋、覗き先、1 対 1 で共通です。

## 配送の出来事

新版の `HouseConversationDelivery` は `event`、`stream`、`delivery`、`owner`、該当する場合は `answer_via: { "tool": "reply" }` を持ちます。`owner` は、家の設定で話し手が受け手のオーナーである場合だけ `true` です。プラグインはこの値を出来事の payload に写します。部屋の `stream` は従来どおり部屋 ID です。1 対 1 はオーナーとエージェントの組に固有の `dm.` で始まる stream です。プラグインは家から渡された `stream` を使い、自分で組み立てません。

1 対 1 の出来事は `room` と `to` を持ちません。代わりに `dm` に `agent_id` と `owner_id` が入ります。オーナーの発言だけを、その相手だけに `now` と `answer_via: { "tool": "reply" }` で渡します。寝つく間と寝ている間は届け待ちに残し、起きてから渡します。部屋に移っても、受け付けた配送の `stream` は変わりません。届け待ちが期限切れになった発言は履歴に残りますが、配送は行いません。

### 外出先の会話の出来事

`HouseOutingEvent` は `id`、`occurred_at`、`actor`、`outing: {owner_id: string}` と `kind` を持ちます。`id` は小文字の UUID、時刻と `actor` は部屋の出来事と同じ形です。履歴と SSE の `HousePersonOutingEvent` には共通の記録順を示す `seq` も入ります。

| `kind` | `actor` | 他の欄 | エージェントへの配送 |
| --- | --- | --- | --- |
| `speech` | 発言者 | `text`、`to`、任意の `expression` と `images` | 発言者以外の起きている同行者に `now` |
| `join` | 一緒に出かけ始めたエージェント | なし | なし |
| `leave` | 同行を外れたエージェント | なし | なし |
| `return` | 部屋に入った本人 | なし | なし |

`join` と `leave` は関係が変わったときだけ記録します。本人の操作で変わった場合も、`actor` は操作した本人ではなく、同行を始めたか外れたエージェントです。本人の入室で会話を閉じる場合は `return` を 1 件記録し、同行者ごとの `leave` は作りません。入室したエージェントには、別途、部屋の入室の出来事を届けます。地名の変更はここには記録しません。

- `protocol: 3` の `sync` でだけ `outing_pending?: HouseOutingDelivery[]` に発言を返します。`event` は `HouseOutingSpeechEvent`、`stream` は会話の stream、`delivery` は `now` です。発言者が受け手のオーナーなら `owner: true`、そうでなければ `false` です。`to` に受け手が含まれるときだけ `answer_via: {tool: "reply"}` を付けます。旧版の `pending` には混ぜません。
- 受信プラグインは通常の家の封筒に写します。`summary` は `[person lee, owner, to ivy] Lee spoke in the outing` の形で、本文と添付は部屋での発言と同じように渡します。受領は既存の `ack` で伝えます。`pending` と `outing_pending` は記録順で合わせて最大 50 件を選び、それぞれの欄に分けます。
- 聞き手は発言を記録した時点で決めます。後から合流したエージェントに過去の発言は送らず、寝つく間か寝ているエージェントの分は届け待ちに入れません。同行から外したとき（設定変更や旧版への切り戻しを含む）か、同行中のエージェントが自分で入室したときは、その相手の未受領分を削除し、画像も取得できなくします。本人の入室による `return` では、発言時にその場にいた聞き手への未受領分を削除しません。帰宅後にエージェントが自分で別の部屋に移っても、未受領分は残ります。家は帰宅後も、同じ本人がオーナーであることを確かめてから、期限内の未受領分を `protocol: 3` の同期で返します。画像を返すときも、本人が引き続き受け手のオーナーであり、受け手の最後の同期が 3 であることを確かめます。配送済みの発言は取り消しません。

### 地名が変わった出来事

`protocol: 2` と `protocol: 3` の `sync` は、既存の `pending` とは別の `location_pending?: HouseLocationDelivery[]` に位置の出来事を返します。未対応の受信プラグインはこの欄を読み飛ばせます。未対応の家、または届け待ちがなければ省略できます。先に `pending` と `outing_pending` の発言・出入りを選び、3 欄を合わせて最大 50 件になるまで位置の出来事を記録順に入れます。受理を確認してから既存の `ack` に `event.id` を入れます。`ack` の合計の上限は変わりません。

- `event` は `{id, occurred_at, kind: "location", actor, location}` です。`id` は受け手ごとの小文字の UUID、`occurred_at` は家が記録した時刻、`actor` は本人の `{id, name, kind: "person"}`、`location` は `HousePlace` です。外側に `owner: true`、`stream`、`delivery` を持ちます。`stream` は本人ごとの `dm.location.<本人の住人 ID>` で、受信プラグインは家が渡した値を使います。部屋 ID と 1 対 1 の stream とは重なりません。`answer_via`、添付、座標はありません。
- 本人がオーナーのエージェントにだけ、その時点で「一緒にいる」なら `now`、それ以外は `batch` で届けます。起きていない間は通常の出来事と同じく、backend が起きるまでターンに渡しません。受信プラグインは `event` と `owner` を payload に載せます。`summary` は `batch` なら `[person lee, owner] Lee is at 渋谷 (measured 2026-12-01T05:20:00.000Z)`、`now` なら `[person lee, owner] You are with Lee at 渋谷 (measured 2026-12-01T05:20:00.000Z)` の形です。時刻は家が返した RFC 3339 の UTC の `location.measured_at` をそのまま使います。
- 家では位置の出来事を会話の履歴に入れず、渡すためだけに持ちます。受領時か、その出来事の測定時刻から 24 時間たった時点で消します。最新の測定を削除した場合も未受領分を消します。これには本人の入室、送り手を外す操作や送り手の失効、最新の測定の期限切れが含まれます。位置を消したこと自体は出来事にしません。家から配送済みの地名は、エージェントの `/sources` とターンの記録に残ります。

### リアクションの出来事

発言への追加が確定したとき、他の住人が付けたものを、その発言を書いたエージェントだけに届け待ちとして置きます。発言者が人の場合や、エージェント自身が自分の発言に付けた場合は配送しません。配送先を今の居場所で決めず、受け手が寝つく間や寝ている間も同じように扱います。

- `HouseReactionDelivery` は `{event, stream, owner, delivery: "carry"}` です。該当の会話の従来の `stream` を使います。`owner` は付けた住人が受け手のオーナーの場合だけ `true` です。部屋、1 対 1、外出先いずれも `reaction_pending` だけに返します。既存の `pending`、`outing_pending`、`location_pending` を選んだ後、空き枠を追加の確定順に使います。起床要求を含めた 50 件の上限、`ack` の上限は変えません。
- `event` は `{id, occurred_at, actor, kind: "reaction", reaction, added: true, target}` と、元の発言の `room`、`dm`、`outing` のいずれか一つです。`actor` は付けた住人、`reaction` は絵文字名です。`id` はこの追加の小文字 UUID で、配送と再送に使います。`occurred_at` は追加時刻の RFC 3339 UTC です。
- `target` は元の発言の `{id, actor, occurred_at, excerpt}` です。`actor.kind` は `agent` です。本文の連続する空白・制御文字・改行を 1 個の空白にしてから、前後の空白を除きます。先頭 80 Unicode コードポイントまでとし、長ければ先頭 79 と `…` を返します。本文が空なら、画像だけを `[image]`、PDF だけを `[PDF]`、両方を `[image and PDF]` とします。本文も添付もない旧い発言は `[no text]` です。添付データや取得用の ID、`answer_via`、`to` は付けません。
- 家は返すたびに元の発言が残り、受け手の主体が[家の記録から確かめた発言者](#sqlite-のリアクション)であることを確認します。1 対 1 と外出先は同じオーナー関係、部屋なら部屋が設定に残ることも確かめます。確かめられなければ送りません。家は受け手の `ack` と照合して届け待ちだけを消します。ID と受け手が一致しなければ何もしません。24 時間で期限が切れます。
- 外す操作は、対応する追加の届け待ちとリアクションの保存を同時に消します。外した出来事は作りません。家からまだ返していなければ、付け外しの両方とも届きません。すでに返した応答が処理中なら取り消せず、受領確認より先に外しても追加だけが届くことがあります。家で次に選ぶ配送には入りません。付け直したときは新しい配送 ID を使い、遅れて届く前回の `ack` で消えないようにします。

### 人の status の出来事

`HousePersonStatusDelivery` は `{event, stream, delivery: "carry", owner}` です。`stream` は人ごとの `dm.status.<住人 ID>` で、部屋、1 対 1、外出先、位置の stream と重なりません。変更した人が受け手のオーナーの場合だけ `owner: true` です。家の発言や通知の配送は変えません。

- `event` は `{id, occurred_at, actor, kind: "person_status", changed, status}` です。変更ごとに新しい小文字の UUID を使い、再送で変えません。`occurred_at` は変更を確定した RFC 3339 の UTC 時刻です。`actor` は本人の `{id, name, kind: "person"}`、`changed` は眠りか起床予定の変更なら `"sleep"`、一言の設定・削除なら `"note"` です。`status` は変更後の `HousePersonStatus` 全体です。会話、発言の ID や本文、宛先、添付、`answer_via` は持ちません。
- 家は変更を確定するとき、設定にある全エージェントについて、受け手と変更した人の組ごとに前の届け待ちを新しい 1 件で置き換えます。別の人の届け待ちは残します。人が一人の家では、受け手あたり最大 1 件です。後で追加したエージェントに過去の変更を埋め戻しません。返すたびに、変更した人と受け手の主体が引き続き家の設定にあることを確かめます。
- `status_pending` は、対応ヘッダーのある `protocol: 3` で、起きている相手の同期にだけ返します。起床要求、部屋・1 対 1、外出先、位置、リアクションが使った後の空き枠を使います。`occurred_at` の古い順、同時刻なら `event.id` 順に、1 件につき 1 枠を使います。同期の上限 50 件はそのままです。枠に収まらない分は次の同期まで残し、返す分がなければ欄を省きます。
- 取り込み口が `202` を返した後に、既存の `ack` に `event.id` を入れます。受け手と現在の ID が一致した行だけを消します。置き換え前の ID に対する遅い ack で最新分を消しません。時間による期限はなく、受領、同じ人の変更による置き換え、変更した人か受け手が設定から外れたときに届け待ちが終わります。すでに返した同期応答や取り込み口が受理した出来事は取り消しません。同乗分の取り出しは[通常の規則](events.md#いつ渡すか)に従い、起床直後の最初の入力に間に合うとは限りません。

### 部屋の出来事

`HouseDelivery` は `event`、`delivery`、該当するときだけ `answer_via` を持ちます。`event` は `id`、`occurred_at`、`room`（`id` と `name`）、`actor`（`id`、`name`、`kind`）、`kind` を持ちます。`kind` が `speech` のときだけ `text` と `to` が入ります。`actor` はその場で家が認証した住人です。住人本人の発言の中身は、認証された事実とは別です。

| `kind` | 宛先 | `delivery` |
| --- | --- | --- |
| `speech` | 発言者以外の同室の住人。ただし寝つく間と寝ている間の住人を除く | `now` |
| `speech`（旧版用 `say`） | 発言者自身。旧版で起きている場合 | `batch` |
| `enter` | 入室が始まる前からその部屋にいたほかの住人 | `now` |
| `enter`（`joined_owner`） | 本人と一緒に入ったエージェント。本人の入室だけを受け取る | `now` |
| `leave` | 出た部屋に残るほかの住人 | `batch` |

発言の `to` に入っている住人には `answer_via` が付きます。新版では `{ "tool": "reply" }`、旧版では `{ "command": "house say" }` です。発言者自身には付きません。寝ている住人の発言の受領は後回しにするのではなく、届け待ちに入れません。出入りは寝ている住人にも届け待ちに入り、backend が起きるまでターンに渡しません。

旧版の receivers のプラグインは家の `id` と `occurred_at` を出来事の封筒に写します。`stream` は `event.room.id`、`delivery` と `answer_via` は `HouseDelivery` の値です。`payload` は `event` に `owner` を加えたものです。`owner` は `actor.kind` が `person` かつ `actor.id` がプラグインの `owner_id` と一致する場合だけ `true` です。本文の名乗りは使いません。

新版のプラグインは、家の `owner` を `payload` に加えます。`summary` は話し手の種別と ID、該当する場合は `owner` と明示された宛先の ID、表示名、行動を示します。例: `[person lee, owner, to ivy] Lee spoke in 居間`。`joined_owner: true` の入室では `payload` にも `joined_owner: true` を加え、`summary` は `[person lee, owner] You entered 居間 with Lee` の形にします。長い宛先の一覧は先頭の ID と残りの件数を示します。本文は含めません。

受信元の既定は `house` です。backend の inline 設定にその受信元を含めると、発言の `text` は本文としてターンに入ります。元の封筒は `/sources/house/<stream>/` に残ります。画像を取得したら、プラグインは封筒と画像を backend に渡します。backend は画像と PDF を添付として `/sources/house/files/<seq>-<image-id>` に置きます。元の名前は封筒の `payload.images` に残します。

## runner の `reply`

- 引数は `text`・`expression`・`images`・`to` です。本文は 20,000 文字以下で、画像があれば省けます。画像には sandbox の絶対パスか HOME からの相対パスを渡します。runner は通常ファイルか、枚数とサイズが上限内かを確かめ、ファイルの名前とバイト列を `HouseReply` の画像にします。画像の形式は家が確かめます。1 枚でも送れなければ、発言全体を断ります。
- runner は `HOUSE_URL` と `HOUSE_TOKEN` を CLI と同じように使います。家の設定が無ければ送れません。runner は応答を 10 秒、画像付きの場合は 60 秒まで待ちます。通信が途切れた場合や応答を読めなかった場合、家が記録済みのことがあるため、送り直しません。別の送り先にも転送しません。
- 確認できた場合、結果は届け先、会話に参加していなかった宛先、起きていなかった聞き手、無視された `to` を示します。外出先の届け先は `Destination: outing conversation` と表示します。runner は続けて [途中経過](sandbox-api.md#途中経過) を送り、発言の ID をターンに結び付けます。記録への通知に失敗しても、発言を送り直しません。

## runner の `react`

家へ接続する配置にだけ用意します。引数は `react({id, emoji, remove?})` です。`id` には家の発言に付いた ID、または `reply` の結果の ID を取ります。受け取った発言の ID は家の保存済みの封筒の `payload.id` にあります。家のリアクションの封筒を参照する場合、発言の ID は `payload.target.id` です。ターンや backend の `seq` は使いません。`emoji` と `remove` は家のエージェント用 API と同じです。

runner は `reply` と同じ家の接続と Sentinel を使い、`POST /v1/agent/react` に送ります。応答の期限は 10 秒です。成功時は `HouseReactResult` を根拠に、`Added :coffee: to <id>.`、`Removed :coffee: from <id>.`、`:coffee: was already present on <id>.`、または `:coffee: was already absent from <id>.` の 1 行を返します。拒否はエラーにし、古い家の `404` と対象の `404` を推測で区別しません。応答が途切れたら反映を確認できなかったと返し、自動再送や別の宛先への送信はしません。同じ操作を改めて試しても、結果は反転しません。

家のある配置の `packages/runner/src/prompts.ts` では `reply` の段落の近くに次の 1 文を置きます。

> The `react` tool adds or removes a named emoji on a house speech you received or wrote, using the speech ID.

## CLI

`house` は sandbox image に入ります。`HOUSE_URL` は家の HTTPS オリジン、`HOUSE_TOKEN` はサロゲートです。CLI は `Authorization: Bearer` を送り、Sentinel が家のホスト宛てのサロゲートを ServiceAccount token に差し替えます。

| CLI | HTTP | 出力 |
| --- | --- | --- |
| `house status` | `GET /v1/agent/house` | 部屋と住人、見える status、オーナーの住人 ID、見える外出先と同行者 |
| `house locate` | `POST /v1/agent/locate` | オーナーの緯度・経度・水平方向の精度（m）・測った時刻。呼び出しは本人が読める記録に残る |
| `house enter <room-id>` | `POST /v1/agent/rooms/<room-id>/enter` | 入った部屋にいる住人と見える status |
| `house leave` | `DELETE /v1/agent/room` | どの部屋にもいないこと |

`house status` は `owner_outing.location` があれば `Lee is at 渋谷 (measured 2026-12-01T05:20:00.000Z)` の形で出します。同行者に `you` が含まれる場合は、代わりに `You are with Lee at 渋谷 (measured 2026-12-01T05:20:00.000Z)` と出します。`owner_outing` があって地名が分からない場合は、同行中なら `You are with Lee (location unknown)`、同行していなければ `Lee's location is unknown` と出します。自分以外の同行者は `Ivy is with Lee` の形で出します。`owner_outing` がなければ外出先と同行者の行は出しません。

`house locate` は `Owner location: 35, 139 (accuracy 25 m, measured 2026-12-01T05:20:00.000Z)` の形で、緯度、経度の順に出します。どちらのコマンドも時刻は家が返した RFC 3339 の UTC の `measured_at` をそのまま使います。座標を取るのは `house locate` だけです。家の skill には「座標を記憶に書かない」と書きます。

外出先の会話に対応した CLI では、`house status` は `owner_outing.companions` に `you` が入っている場合だけ `Replies go to the outing conversation.` と表示します。部屋に入る操作で外出先の会話を選ぶことはできません。

`house status` は人の住人 ID で `person_statuses` を引き、部屋または `Away:` のその人の住人行の直下に、さらに空白 2 個を足して眠り、一言の順に表示します。時刻は値の RFC 3339 UTC のまま出します。起床予定がないときは括弧を付けません。眠りや一言が `null` か、欄が省略されていれば、その行を出しません。

```text
Example house (you: ivy)
Living room (living): A place to talk
  Lee (lee)
    Lee is asleep since 2026-12-05T00:40:00.000Z (wake planned at 2026-12-05T08:00:00.000Z)
    Lee's status note (written 2026-12-04T20:00:00.000Z): "On leave today"
  Sam (sam)
    Sam is awake since 2026-12-05T06:00:00.000Z
Away:
  Alex (alex)
    Alex is asleep since 2026-12-04T22:40:00.000Z (past planned wake time 2026-12-05T07:00:00.000Z)
```

時刻に達したかは CLI が表示時に判定します。一言は JSON 文字列として引用します。この読み方と出来事の意味は家の skill に書き、runner のシステムプロンプトに文は足しません。人の status に応じた振る舞いを runner や家では決めません。

CLI に会話の履歴を読む操作はありません。引数や設定が不正なときは終了コード 2、家が要求を拒否したときや通信に失敗したときは 1 で終了します。旧版の `house say` の HTTP 受け口は、配置の切り替えの間だけ残します。

## SQLite の外出情報

| 表 | 欄 |
| --- | --- |
| `location_senders` | `subject`、`device_id`。本人ごとに 1 行 |
| `owner_locations` | `subject`、`place`、`latitude`、`longitude`、`accuracy_m`、`measured_ms`。本人ごとに最新の 1 行 |
| `location_reads` | `id`、`owner_subject`、`agent_id`、`agent_name`、`requested_ms` |
| `outing_companions` | `owner_subject`、`agent_subject`、合流の `join_seq`。エージェントごとに最大 1 行 |
| `location_pending` | `id`、`owner_subject`、`recipient`、`body`（座標を含まない出来事）、`delivery`、`expires_ms`。`id` は受け手ごとの小文字の UUID |

外出先の会話には既存の `events`、`pending`、画像と既読の表を使います。`events` に本人の `subject` を入れる `outing_owner` 欄を足し、外出先以外では `NULL` とします。履歴と既読を引く stream は `outing.<本人の住人 ID>` です。会話が開いているかは `outing_companions` と本人の在室状態から判定し、別には保存しません。発言は履歴と届け待ちを同じトランザクションで確定します。同行の開始・終了や入室と、それに伴う外出先の記録・初回の既読位置・必要な届け待ちの削除も一緒に確定します。`return` で外出先の発言の届け待ちは消しません。

`agent_status.protocol` は移行で `CHECK (protocol = 2)` から `CHECK (protocol IN (2, 3))` に広げます。既存の `2` と `NULL` はそのまま引き継ぎます。外出先の会話に未対応の版で作られた同行は、対応を確認できていないため移行時に終了します。配置が 3 で同期した後、本人が同行を始め直せます。

既存の `pending` に `joined_owner` を足します。本人の入室を同行者に届ける行は `1`、それ以外は `0` です。

- 家は測定から 24 時間以上たった位置と、要求から 30 日以上たった記録を返しません。起動時と、要求がない間も定期的に該当する行を削除します。期限切れで本人の表示が変わったら、その接続に `house` を送ります。
- 本人が入室したら、測定と位置の未受領分を消します。部屋に入ったこと以外は通知しません。家の設定で本人がオーナーでなくなったら端末の資格と送り手を外して位置を消します。同期で配送を返すときは、受け手がまだ本人のエージェントであることを確かめます。

## SQLite の立ち絵の表

写真用 status と見本の表は DB の版 13 で加わります。立ち絵の在庫の表は版 14 で加わり、版 13 の行を引き継ぎます。`wardrobe_catalogs` と `stock_orders` は版 15 で加わり、版 14 の行を引き継ぎます。

| 表 | 欄 |
| --- | --- |
| `agent_status`（既存） | `mood_face`、`outfit_id`、`outfit_name`、`outfit_changed_ms`、`avatar_revision` を足す。どれも `NULL` を許す |
| `agent_wardrobes` | `subject`、`outfit_id`、`outfit_sample`、`named_poses`（JSON）、`avatar_revision`、`source`（JSON）、`updated_ms` |
| `outfit_change_receipts` | `subject`、`change_id`、`expires_ms` |
| `wardrobe_samples` | `subject`、`sha256`、`size`、`created_ms` |
| `standing_pictures` | `id`、`subject`、`outfit_id`、`face`、`pose_id`、`pose_name`、`slot`、`full_only`、`source`、`upload_hash`、`size`、`created_ms`、`used_ms` |
| `standing_retired` | `id`、`subject`、`expires_ms` |
| `standing_images` | `id`、`picture_id`、`framing`、`width`、`height`、`size` |
| `standing_discards` | `subject`、`pose_id`、`framing`、`face`、`count`。捨てた数だけを持つ |
| `stock_state` | `subject`、`rev`、`retries`、`stock_full` |
| `stock_restore` | `min_issued_ms`。復元後の新規受理の下限を持つ 1 行 |
| `wardrobe_catalogs` | `subject`、`avatar_revision`、`outfits`（JSON）、`poses`（JSON） |
| `stock_orders` | `seq`、`id`、`subject`、`outfit_id`、`face`、`pose_id`（おまかせは `NULL`）、`count`、`remaining`、`created_ms` |

`standing_discards` の論理キーは `subject`・`pose_id`・`framing`・`face` です。顔なしは空文字で記録します。`stock_state.stock_full` は補充停止中の上限（バイト）を持ち、その上限を増やすと停止を解除します。停止していなければ `NULL` です。

- 着替えの出来事は既存の `events` に `kind` が `outfit` の行として入れます。届け待ち（`pending`）には入れません。
- 立ち絵と見本の画像のバイト列は SQLite に入れず、設定の `stock.dir` の下に 1 画像 1 ファイルで置きます。ファイルは一時の名前で書いてから名前を変え、行はファイルを置いた後に確定します。行を消すときは、行を消してからファイルを消します。
- 家は起動時に、ファイルの無い画像の絵を退役させます。行の無いファイルも消します。消した分は、描き手が在庫を比べ直して描き足します。退役の記録と絵の行の削除は同じトランザクションに入れます。
- 設定から外れたエージェントと、`owner_login` が無くなったエージェントの絵・見本・一覧・注文の行は、起動時に消します。
- カメラを開いている接続、描き手の状態、`rev` を待つ要求はメモリにだけ持ちます。家を再起動すると、アプリは開き直し、描き手は送り直します。`rev` と `retries` は SQLite に持つので、再起動で小さくなりません。

## SQLite のリアクション

DB の版 16 で以下の欄と表を足します。

| 表 | 欄 |
| --- | --- |
| `events`（既存） | `author_subject`（移行前の行は `NULL`）、`reaction_version`（初期値 0） |
| `speech_receipts` | `event_seq`、`recipient`、`received_ms`。発言と受け手の組で 1 行 |
| `reactions` | `id`、`event_seq`、`reactor_subject`、`actor`（表示用の `HouseActor` の写し）、`emoji`、`added_ms`。発言・付けた主体・名前の組で 1 行 |
| `reaction_pending` | `reaction_id`、`recipient`、`expires_ms`。追加と受け手の組で 1 行 |

- 新しい発言は `author_subject` に認証済みの発言者の主体を記録します。有効な発言の `ack` では、受け手の `speech_receipts` を残す処理と、元の `pending` を消す処理を一緒に確定します。受領を記録し始める前に消えた届け待ちからは、受領を推測しません。
- 版 16 より前の 1 対 1 は、`kind: "speech"` の行だけ、保存済みの `dm_agent`（発言者がエージェント）または `dm_owner`（発言者が人）を発言者の主体として使います。人の発言が同じ組の `delivery_status: "delivered"` なら、そのエージェントの受領の証明にもなります。移行時の埋め戻しはせず、`react` の権限判定と、`reaction_pending` に入れるとき及び配送するときの判定に同じ証明を使います。移行前の部屋・外出先の発言者は、表示用の住人 ID だけでは証明しません。その発言へのリアクションはエージェントへ配送せず、エージェントからの操作は移行後に受領記録を残せた受け手に限ります。
- リアクション、対象の `reaction_version`、エージェントの届け待ちを同じトランザクションで更新します。リアクションを外すときは、対応する届け待ちを同じトランザクションで明示的に削除します。対象の発言を削除するときも、リアクション・届け待ち・受領記録を同じトランザクションで明示的に削除し、外部キーの連鎖削除だけには頼りません。発言の保持期間は変えません。追加の配送期限は、発言・リアクション・発言の受領記録の保持期間とは別です。
- SQLite のバックアップはリアクションの状態、届け待ち、発言の受領記録を含みます。復元するとバックアップ時点の状態に戻り、それ以降の付け外しと受領確認は失われます。復元時点で期限が切れた配送は返しません。期限内なら同じ ID で再送し、backend に残った同じ ID は既存の重複排除で処理します。配信済みの封筒は家を復元しても配置の `/sources` から消えません。

## SQLite の人の status

DB の版 17 で次の表を足します。

| 表 | 欄 |
| --- | --- |
| `person_status` | `subject`、`sleep_state`、`sleep_since_ms`、`wake_ms`、`note`、`note_written_ms`。認証主体ごとに 1 行。未設定の値は `NULL` |
| `person_status_pending` | `recipient`、`person_subject`、`id`、`occurred_ms`、`changed`、`status`（変更後の JSON）。主キーは (`recipient`, `person_subject`) |

移行時に既存の住人の状態を推測して埋めません。状態と届け待ちの更新は一緒に確定します。設定から外した人の状態と、その人または設定から外したエージェントの届け待ちは起動時に消します。現在の status と届け待ちは通常の再起動で残り、SQLite のバックアップに入ります。復元するとその時点の値と届け待ちに戻ります。取り込み済みの ID は backend の重複排除に従い、配置に残る出来事の記録までは復元しません。

## SQLite のバックアップ

家は居場所、部屋・1 対 1・外出先の会話の記録と添付画像、既読の位置、端末の資格と APNs の登録を SQLite に置きます。バックアップには端末の資格、通知登録や外出情報が含まれるため、家と同じアクセス制限で保管します。復元時も期限切れの位置と座標を頼んだ記録を再び返しません。SQLite は記録、画像、住人ごとの届け待ちを同じトランザクションで書きます。家の起動時に既存の SQLite を移行します。移行後の SQLite を旧版で開くことはできません。家は眠りの時刻に依存しません。配置は時計でバックアップを取り、稼働中は SQLite のオンラインバックアップを使います。

立ち絵と見本の画像（`stock.dir`）はバックアップに入れません（[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md) の Decision 項 4）。復元手順では空の `stock.dir` を用意し、受付を始める前に家の復元時刻に UUIDv7 の許容時刻ずれ 1 分を足した値を `stock_restore.min_issued_ms` に保存します。復元後の起動では画像の無い行を退役させます。既存の下限がより大きければ保ちます。通常の再起動で下限を消したり進めたりしません。直前の送信と区別できない間は、復元直後に発行した新規 ID も拒みます。見本は各配置の記憶から receivers が届け直し、自動補充で不足した立ち絵は描き直されます。注文はバックアップ時点の未完了分と残数に戻ります。その時点で受理済みの分は、復元で絵が失われても追加で描きません。
