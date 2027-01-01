# 家の設定

家のサーバーの設定です。家の全体は[家のサーバー](../house.md)にあります。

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
- 部屋の `id` は一意です。英小文字・数字・`_`・`-` で始まり、以降は `.` も使えます。上限は 128 文字です。`description` は空白だけでない 1,024 文字以下の文字列です。[住人が書き換えた説明](agents.md#部屋の説明を書き換える)があっても必須です。住人の文の上限は設定の文には適用しません。`capacity` は正の整数か、無制限を示す `null` です。既定の部屋や特別扱いする部屋はありません。
- `agents` の `id` は同じ形式で上限 64 文字です。`service_account` は `<namespace>/<name>` で一意です。`owner_login` は `people` に登録した GitHub ログイン名です。大文字と小文字は区別しません。未設定のエージェントとの DM は開きません。`dm.` で始まる ID は DM、位置、出入りの知らせの stream に、`outing.` で始まる ID は外出先の会話の stream に予約し、部屋には使えません。移行前に `outing.` で始まる部屋 ID を改名してください。そのままでは新しい家が設定を拒み、起動しません。
- `agents` は、家につながってよいエージェントの登録です。設定で選べるのは[初回登録時の住まい](#初回登録時の住まい)だけです。住んでいるかは家が [SQLite](storage.md#sqlite-の住まい) に持ちます（[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。設定から外すと接続できなくなりますが、家を離れている印は消しません。
- `avatar_url` は既定の画像、`avatar_urls` は表情ごとの画像の URL です。いずれも任意で、認証情報とフラグメントを含まない HTTP または HTTPS の URL です。指定した表情の絵がない場合は `avatar_urls.neutral`、次に `avatar_url` を使います。ブラウザが画像を取得します。家は画像を代理で取得しません。
- `personal_url` は個人のページの HTTPS URL です。省略した場合や、認証情報・フラグメントを含むなど有効な HTTPS URL でない場合は公開しません。リンク先へ家の認証情報は渡しません。
- `people` は省略できます。`login` は GitHub のログイン名です。大文字・小文字を区別せず、小文字にした値を住人 ID として使います。`name` は家での表示名です。人とエージェントの間で ID は重複できません。発言の宛先には住人 ID を使います。
- `web_dir` は[人の画面](screen.md)のビルド出力を置いたディレクトリです。省くと、家の `dist/` の隣の `web/` を使います。イメージでは `/app/web` で、画面のビルド出力が入っています。ソースから起動するときは `packages/house-web/dist` を指定します。
- `stock` は省略できます。`{"dir": "/data/stock", "max_bytes_per_agent": 536870912}` の形で、[立ち絵の在庫](agents.md#立ち絵の在庫)の画像の置き場と、エージェントごとの上限（バイト）を決めます。省いた欄の既定はこの例の値です。`dir` は SQLite と同じ永続の場所に置きます。
- `listen` を省くと `0.0.0.0:8080` です。サーバーの待ち受けは HTTP です。公開側では TLS を終端します。
- SQLite の既定は `/data/house.sqlite` です。イメージは UID/GID 1000 で動きます。SQLite ファイルと WAL を書ける永続ディレクトリを用意し、同じファイルを複数の家のプロセスで開かないでください。

## 初回登録時の住まい

[ADR-0156](../adr/0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md) に対応していない家は、次の欄があると起動しません。

`agents[].initial_resident` は任意の真偽値です。省略または `true` なら住人として、`false` なら家を離れた状態で始めます。`null` や文字列は受け付けません。例えば、上の `ivy` に `"initial_resident": false` を加えて新規登録すると、家に戻すまで間取りには載らず、`lee` の DM の相手になります。オーナーから送れるのは[配置の対応を家が確かめた後](people.md#人の画面の-api)です。`owner_login` がなければ DM も家に戻す操作もできません。

初回かどうかは `service_account` から決まる主体で区別します。同じ主体なら、設定値を変えても、欄や登録を外してから戻しても、保存した住まいを使います。別の主体には引き継ぎません。既存 DB に初回登録の表がない場合は、登録を変える前に [v0.64.0 で初回登録の記録を作ってください](storage.md#初回登録の導入と切り戻し)。

## 入室の許可と家の道具

[ADR-0132](../adr/0132-offer-house-mcp-tools-only-in-their-rooms.md) の設定です。次は `rooms` と `mcp` の例です。住人 ID は `agents` に `fern` と `moss`、`people` に `lee` を登録したものとします。

```json
{
	"rooms": [
		{
			"id": "workroom", "name": "仕事部屋", "description": "仕事をする部屋", "capacity": 3,
			"allowed_residents": ["fern", "lee"], "mcp_servers": ["calendar", "books"]
		},
		{
			"id": "study", "name": "書斎", "description": "本を読む部屋", "capacity": null,
			"mcp_servers": ["books"]
		}
	],
	"mcp": {
		"relay": { "url": "https://relay.example.com", "token_file": "/run/relay/token" },
		"servers": [
			{ "id": "calendar", "tools": [{ "name": "list_events" }, { "name": "create_event" }] },
			{ "id": "books", "tools": [{ "name": "search" }] }
		]
	}
}
```

### 入室の許可

`rooms[].allowed_residents` は入室を許す住人 ID の配列です。人は小文字のログイン名、エージェントは `agents[].id` で指定します。表示名や ServiceAccount ではありません。省略すると全員が入れます。`[]` なら誰も入れません。`null`、未登録の ID、重複は設定の誤りです。道具のない部屋にも設定できます。

- 家は部屋を特定した後、定員を調べる前に入室の許可を確かめます。許可がなければ `403`（`{"error":"room access denied"}`）です。満員なら `409` です。どちらも出入りを記録せず、元の居場所、同行、位置を変えません。[本人と一緒に入るエージェント](people.md#一緒にいる)にも一人ずつ許可が要ります。
- 設定は起動時に読みます。入室を許されなくなった住人は、要求を受ける前に `room_members` から外します。部屋を設定から除いたときと同じく、退室の出来事は作りません。過去の記録と、在室中に受け手が決まった部屋の届け待ちは残します。許可を戻しても自動で入室しません。
- この一覧は入室の条件です。人が部屋を覗き、履歴を読み、配信を受ける範囲は変えません。部屋を返す API や出来事に `allowed_residents` と `mcp_servers` を写しません。

### 部屋に置く MCP サーバー

- `rooms[].mcp_servers` は `mcp.servers[].id` の配列です。省略と `[]` はその部屋に道具を置かない指定です。同じ部屋での重複と未定義の ID は誤りです。上の例では、Moss は書斎で本を探せますが、仕事部屋には入れず、予定を登録できません。
- `mcp` を省略すると[家の MCP](mcp.md) の口は開きません。指定する場合は `relay` と `servers` が必須です。`relay.url` は[中継サービス](mcp.md#家から中継への要求)の HTTPS オリジンです。認証情報、パス、クエリ、フラグメントは付けません。`relay.token_file` は中継専用の audience を持つ家の projected ServiceAccount token の絶対パスです。上流の URL や鍵は指定しません。
- `servers` は上流の定義の配列です。`id` は中継と取り決めた一意の名前です。英小文字で始まり、英小文字と数字だけを使います。`tools` は許す道具の配列です。各要素は必須の `name` と任意の `hint` を持ちます。上流の道具名と大文字・小文字を含めて完全一致させます。同じ上流での重複やワイルドカードは使えません。`servers`、`tools` は空でも構いません。`tools` の省略は誤りです。
- `hint` は[道具の一覧](mcp.md#道具の一覧)に加える案内です。空白だけでない 1,024 文字以下の文字列で、入室できないエージェントにも見えます。資格や非公開の値は入れません。`hint` に対応していない家はこの欄があると起動しません。旧版へ戻すときはこの欄も外します。
- 家が出す名前は `<id>__<name>` です。`name` は半角英数字と `_`、`-`、`.` の 1 文字以上で、家が出す名前全体で 128 文字以下とします。例は `calendar__list_events` です。どの部屋にも置かない上流の道具は出しません。
- 知らない欄、型や参照の誤りがあれば家は起動しません。中継の応答や token の読み取りは起動の条件にしません。失敗時は道具だけを使えなくします。

## エージェントの認証

`agents` が空なら、エージェント用 API は全員を拒否します。空でなければ `auth` に次のいずれか、または両方が必要です。

| 設定 | 必須 | 任意 |
| --- | --- | --- |
| `gated_assertion` | `issuer`、`jwks_url`、`public_url` | なし |
| `tokenreview` | `url`、`token_file`、`audiences` | `ca_file` |

- gated の後ろでは `Gated-Assertion` を確かめます。`aud` は `public_url` の小文字のホスト名です。要求の `Host` は使いません。gated 用の audience を持つ ServiceAccount token を `Authorization: Bearer` で gated に渡します。
- TokenReview には家の ServiceAccount の token を `token_file` で渡します。`url` は Kubernetes API server の HTTPS URL です。`ca_file` を省くと Node の既定の CA を使います。`audiences` は 1 つ以上で、Kubernetes API server 自身の audience ではなく、家を呼ぶために発行する token の audience を並べます。家の ServiceAccount には TokenReview の `create` 権限が必要です。
- 両方を設定したときに `Gated-Assertion` があれば、assertion で判定します。失敗しても TokenReview には進みません。assertion がなければ Bearer token を TokenReview で確かめます。
- receivers、sandbox の `reply` と CLI は配置の同じ ServiceAccount として呼びます。receivers には実 token を渡します。sandbox はサロゲートを送り、Sentinel が本物に差し替えます。

## APNs の送信設定

`apns` は省略できます。指定する場合は、次の欄をすべて設定します。

| 欄 | 値 |
| --- | --- |
| `team_id` | 署名鍵を持つ Apple Developer のチーム ID |
| `key_id` | APNs の署名鍵の ID |
| `key_file` | 配置から Secret として渡す `.p8` ファイルのパス。鍵は P-256 の PEM 秘密鍵 |
| `topic` | 配信先アプリの bundle ID。Penelope は `io.github.yuanying.penelope.phone` |

この設定がそろい、鍵が読めて有効で、`auth.github.public_url` が HTTPS のときだけ APNs の送信を有効にします。`apns` の設定が不足・不正の場合や鍵を読めない場合は、APNs の送信だけを止め、家は起動を続けます。

家は APNs へ HTTP/2 で直接送り、端末の登録の `environment` に従って sandbox と production を選びます。ES256 の認証 JWT は 50 分間使い回します。送信の試行は 1 回だけです。`410`、または `400` の `BadDeviceToken`・`DeviceTokenNotForTopic` では、送信に使った登録を消します。その送信を始めた後に登録し直されたものは消しません。送信ログに残すのは登録の識別子と結果だけです。会話、端末の資格、APNs の device token、鍵の値は出しません。
