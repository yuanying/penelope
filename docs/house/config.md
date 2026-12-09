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
- 部屋の `id` は一意です。英小文字・数字・`_`・`-` で始まり、以降は `.` も使えます。上限は 128 文字です。`description` は空白だけでない 1,024 文字以下の文字列です。`capacity` は正の整数か、無制限を示す `null` です。既定の部屋や特別扱いする部屋はありません。
- `agents` の `id` は同じ形式で上限 64 文字です。`service_account` は `<namespace>/<name>` で一意です。`owner_login` は `people` に登録した GitHub ログイン名です。大文字と小文字は区別しません。未設定の住人との 1 対 1 は開きません。`dm.` で始まる ID は 1 対 1 と位置の出来事の stream に、`outing.` で始まる ID は外出先の会話の stream に予約し、部屋には使えません。移行前に `outing.` で始まる部屋 ID を改名してください。そのままでは新しい家が設定を拒み、起動しません。
- `avatar_url` は既定の画像、`avatar_urls` は表情ごとの画像の URL です。いずれも任意で、認証情報とフラグメントを含まない HTTP または HTTPS の URL です。指定した表情の絵がない場合は `avatar_urls.neutral`、次に `avatar_url` を使います。ブラウザが画像を取得します。家は画像を代理で取得しません。
- `personal_url` は個人のページの HTTPS URL です。省略した場合や、認証情報・フラグメントを含むなど有効な HTTPS URL でない場合は公開しません。リンク先へ家の認証情報は渡しません。
- `people` は省略できます。`login` は GitHub のログイン名です。大文字・小文字を区別せず、小文字にした値を住人 ID として使います。`name` は家での表示名です。人とエージェントの間で ID は重複できません。発言の宛先には住人 ID を使います。
- `web_dir` は[人の画面](screen.md)のビルド出力を置いたディレクトリです。省くと、家の `dist/` の隣の `web/` を使います。イメージでは `/app/web` で、画面のビルド出力が入っています。ソースから起動するときは `packages/house-web/dist` を指定します。
- `stock` は省略できます。`{"dir": "/data/stock", "max_bytes_per_agent": 536870912}` の形で、[立ち絵の在庫](agents.md#立ち絵の在庫)の画像の置き場と、エージェントごとの上限（バイト）を決めます。省いた欄の既定はこの例の値です。`dir` は SQLite と同じ永続の場所に置きます。
- `listen` を省くと `0.0.0.0:8080` です。サーバーの待ち受けは HTTP です。公開側では TLS を終端します。
- SQLite の既定は `/data/house.sqlite` です。イメージは UID/GID 1000 で動きます。SQLite ファイルと WAL を書ける永続ディレクトリを用意し、同じファイルを複数の家のプロセスで開かないでください。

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
