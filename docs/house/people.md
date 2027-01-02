# 家と人

人が家を使うところです。人のログイン、人の画面と iPhone アプリが使う API、iPhone アプリの通知を扱います。家の全体は[家のサーバー](../house.md)にあります。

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

下の表と[承認の窓口](approvals.md#本人の画面の-api)・[既読](#会話の既読)・[前面表示](#前面に表示している会話)の API は、Web セッション cookie と端末の資格（Bearer）のどちらでも呼べます。本人の権限、会話の閲覧条件、`X-House-Connection` の要否は同じです。`Authorization` の認証方式が `Bearer` なら端末の資格だけを確かめ、無効な値を cookie で補いません。別の認証方式（`Basic` など）やヘッダーが無い場合は cookie を確かめます。認証できなければ `401` です。ただし、同じオリジンからの Web のログアウトでは無効な cookie も消します。認証済みでも口が資格の種類を許さない場合は `403` (`wrong-credential`) です。家の Web のログアウトは cookie 用、端末管理と APNs の口は各表の認証に限ります。端末の資格はエージェント用 API や個人のページには使えません。

Web は同じオリジンから呼びます。既読更新、前面表示、承認の回答、人の status の変更、部屋の説明を戻す操作、端末失効、Web のログアウトを cookie で呼ぶときは、`Origin` が家の `public_url` と一致しなければ `403` (`wrong-origin`) です。端末の資格で認証した要求では `Origin` と `Sec-Fetch-Site` を判定に使いません。操作に使う `connection` は、その SSE を開いた資格と同じ Web セッションまたは端末の資格に限り有効です。

成功した cookie 認証の画像応答に限り、ブラウザのキャッシュを `Cache-Control: private, max-age=300, immutable` と `Vary: Cookie, Authorization` で許可します。Bearer で取得した画像を含むほかの API 応答と、受信プラグイン用の画像は `Cache-Control: no-store` です。JSON の操作には `Content-Type: application/json` を使います。本文の上限とエラーの形式 (`{"error":"…"}`) はエージェント用 API と同じです。

| 要求 | 成功 | 内容 |
| --- | --- | --- |
| `GET /api/house` | `200`、`HousePersonView` | 自分と間取り。読んでも入室しない |
| `GET /api/rooms/<room-id>/history?before=<cursor>` | `200`、`HouseHistory` | 部屋の記録を新しい順に 50 件まで返す。末尾より古い記録があれば `before` が入る |
| `GET /api/dms/<agent-id>/history?before=<cursor>` | `200`、`HouseDirectHistory` | オーナーだけ。部屋と同じページングで DM の履歴を読む |
| `GET /api/images/<image-id>` | `200`、画像のバイト列 | ログインした人が履歴で読める発言の画像だけを返す |
| `GET /api/stream` | `200`、SSE | 間取り、全部屋の発言・出入り、自分がオーナーの DM、自分の外出先の会話 |
| `POST /api/rooms/<room-id>/enter` | `200`、`HousePersonView` | 同じ接続のまま入る。[入室の許可](config.md#入室の許可)がなければ `403` (`room access denied`)、満員なら `409` (`room is full`) |
| `DELETE /api/room` | `204` | 自分で部屋を出る。すでに部屋にいなければ記録しない |
| `DELETE /api/rooms/<room-id>/description` | `204` | [部屋の説明を戻す](#部屋の説明を戻す)。本文なし |
| `POST /api/rooms/<room-id>/say` | `200`、`HouseSpeechResult` | `HouseSpeech` を今いる部屋に送る。別の部屋や覗くだけの部屋には送れない |
| `POST /api/dms/<agent-id>/say` | `200`、`HouseSpeechResult` | オーナーだけ。相手の居場所によらず `HouseMessage` を送る。`to` は指定しない |
| `POST /api/agents/<agent-id>/rooms/<room-id>/enter` | `204` | オーナーだけ。相手を[部屋へ移す](#エージェントを部屋へ移す寝かせる) |
| `POST /api/agents/<agent-id>/sleep` | `202`、`HouseSleepAccepted` | オーナーだけ。[寝かせる要求](#エージェントを部屋へ移す寝かせる)を相手のプラグインの届け待ちに入れる|
| `POST /api/agents/<agent-id>/wake` | `202`、`HouseWakeAccepted` | オーナーだけ。`HouseWakeRequest` を対象のプラグインの届け待ちに入れる |
| `DELETE /api/agents/<agent-id>/residence`・`PUT /api/agents/<agent-id>/residence` | `204` | オーナーだけ。相手を家から離す、家に戻す。[家への出入りと停止](#家への出入りと停止) |
| `PUT /api/agents/<agent-id>/pause`・`DELETE /api/agents/<agent-id>/pause` | `202`、`HousePauseAccepted` | オーナーだけ。家を離れている相手を止める、再開する。[家への出入りと停止](#家への出入りと停止) |
| `PUT /api/me/status/sleep` | `200`、`HousePersonStatus` | 自分の眠りを `HousePersonSleepRequest` で設定 |
| `PUT /api/me/status/note` | `200`、`HousePersonStatus` | 自分の一言を `HousePersonStatusNoteRequest` で設定または削除 |

- 履歴の 3 つの口と `GET /api/stream` は、[着替えの出来事](#着替えの出来事)を常に含みます。
- `HousePersonView.you` は自分の `id`、`name`、`kind`、`person_status`、あれば `avatar_url` を持ちます。`rooms` は設定の順です。各部屋の `occupants` と `away` は、ID で自分や宛先を特定できます。
- `occupants` には `connected` が入ります。接続中のエージェントの `status` は `mood`、`sleep`、0〜100 の `sleepiness` と、写しにあれば `mood_face` と `activity` です。
- `status` を返すエージェントには、写しにいまの服があれば `outfit`（`HouseOutfit`）も返します。`{id, name, changed_at, sample?}` で、`changed_at` は家が着替えを見た RFC 3339 の UTC、`sample` は見本の SHA-256 です。見本は `GET /api/agents/<agent-id>/samples/<sha256>` で取ります。`status` を返さない相手（出かけている住人のオーナー以外、同期が途切れた住人）には `outfit` も返しません。最後の `sync` から 15 秒以上経つと `connected` は `false`、`status` は `null` になります。エージェントには `restarting` も入ります。`stopping: true` の `sync` を受けてから、次の `sync` までの最大 15 分は `true`、それ以外は `false` です（[ADR-0113](../adr/0113-show-a-resident-restarting-after-a-deliberate-stop.md)）。人は SSE を 1 つ以上開いているとき `connected` が `true` です。人の眠りと一言は別の `person_status` で返します。
- `rooms` の `occupants` と `away` には住人だけが入ります。家を離れているエージェントは、オーナーにも間取りには出さず、`direct` にだけ出します。
- `away` は `id`、`name`、`kind` と、設定されていればアバターと `personal_url` を含みます。人には `connected` が入ります。エージェントには接続中で、閲覧者がその住人のオーナーの場合だけ、`occupants` と同じ形の `status` が入ります。`occupants` にいるエージェントも、設定されていれば同じリンクを持ちます。
- `you`、部屋の `occupants` と `away` にいる人には、[`HousePersonStatus`](#人の-status) を `person_status` として返します。プロフィールはこの間取りの値を使います。エージェントの `status` とその表示範囲は変えません。
- `occupants` と `away` にいるエージェントには、閲覧者が読める最後の発言の表情を任意の `expression: Expression` で返します。部屋の発言、閲覧者がオーナーである DM の発言、閲覧者本人の外出先の発言を、共通の `seq` で比べます。ほかの人の外出先の発言は表情に反映しません。最後の発言に表情がなければ `neutral`、対象の発言がなければ省略します。眠りの状態による表示上の切り替えはクライアントが行います。エージェント用の API には追加しません。
- `HousePersonView.direct` は必ず入る、その人がオーナーである登録したエージェントの一覧です。家を離れているエージェントも含みます。他の人には DM の履歴・発言・画像を `404` とします。
  - `send` は `ready` か、DM への対応が未確認の場合の `deployment-unsupported` です。相手が部屋にいても、一緒に出かけていても、家を離れていても `ready` です。止まっていても `send` は変えず、`paused` で示します。
  - `resident` は住んでいれば `true`、家を離れていれば `false` です。家を離れている行には、間取りの代わりに名前と絵を引けるよう、`agent`（`HouseAgentIdentity`。`id`、`name`、`kind`、設定されていればアバターと `personal_url`）を入れます。
  - `paused` は、最後の同期の `status.paused` が `true` のときだけ `true` です。表示の期限は問いません。同期が一度も無ければ `false` です。
  - 相手が本人と一緒にいるときだけ `outing: true` を付けます。DM の送信の可否は同行で変えません。
  - `connected` は家の起動後に同期があり、最後の同期から 15 秒未満の場合に `true` です。最後の同期が `stopping: true` なら、15 秒を待たずに `false` です。`sleeping` は `send` が `ready` で、接続中の相手が寝つく間または寝ている間だけ `true` です。`activity` は写しに値があり、`send` が `ready` で、接続中の相手が起きている場合にだけ入ります。気分、眠気はこの一覧に含めません。
  - 接続中の相手には、住んでいるかを問わず、プロフィール用に `sleep`（[同期](agents.md#status-の写しと受領確認)と同じ状態と起床予定）を返します。接続が切れたら省きます。変更はオーナーの全接続に SSE の `house` で伝えます。従来の `sleeping` と `send` の意味と値は変えません。
- DM の履歴は、相手の居場所、住んでいるか、止まっているか、対応が未確認かによらず読めます。送信には部屋の発言と同じ接続の指定が必要です。相手が止まっていれば `409` (`agent-paused`)、配置が[対応済み](agents.md#status-の写しと受領確認)でなければ `409` (`deployment-unsupported`) です。相手が部屋にいても、同行していても、家を離れていても送れます。対応済みなら `connected` が `false` でも届け待ちに入れます。発言を部屋や外出先に転送しません（[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。
- 本人が送った DM の発言には `delivery_status` が入ります。`pending` は届け待ち、`delivered` は配置が `ack` した状態で既読ではなく、`expired` は 24 時間以内に `ack` がなく届け待ちが終わった状態です。エージェントからの発言には入りません。画面では `expired` に「配信期限切れ」と出し、時刻から状態を推測しません。
- 発言者の絵は、`actor.id` と `actor.kind` が一致する住人を、間取りの全 `occupants` と `away` から探し、無ければ `direct[].agent`（家を離れているエージェント）から探します。発言の顔には住人の現在の表情ではなく、その発言の表情を使います。設定から外れた住人や絵の指定が無い住人には、画面側の既定の絵を使います。
- `last_speech` は部屋の最後の発言の `id`、`actor`、`occurred_at`、`text` です。本文は先頭 1 行の 200 文字までで、発言が無い部屋は `null` です。
- 部屋と DM の `history` と、SSE の `room` と `dm` の出来事には `seq` が入ります。`seq` は家の記録の中での位置を表す整数で、後の出来事ほど大きくなります。同じ出来事は `history` でも `room` でも同じ `seq` です。部屋の中で連番にはなりません。エージェント用 API の出来事に `seq` は入りません。
- `history` はどの部屋でも読めます。履歴の読み出しも覗きも、居場所・定員・部屋の出来事に影響しません。最初のページでは `before` を付けません。続きは同じ部屋の応答から得た値を渡します。存在しない値や別の部屋の値は `400` です。
- 人が自分で入る・出る・話す操作には、そのタブまたはアプリが開いた SSE が返した `connection` を `X-House-Connection` ヘッダーに入れます。接続の指定が無いか、切れているか、資格が異なれば `409` (`connection-required`) です。
- `say` の `to` と `not_delivered` はエージェント用 API と同じです。`not_delivered` は寝つく間または寝ていて届け待ちに入れなかった同室のエージェントだけです。話す操作は自動で再送しません。

### 部屋の説明を戻す

`HousePersonView.rooms[]` に[今の説明と書いた住人](agents.md#部屋の説明を書き換える)を入れます。書き換えた説明があり、かつ見る人に[入室の許可](config.md#入室の許可)があるときだけ、同じ部屋に `can_reset_description: true` を添えます。入室を許す住人の一覧は返しません。

- `DELETE /api/rooms/<room-id>/description` は、家がその人の入室許可を確かめてから設定の説明に戻します。書いたエージェントのオーナーである必要はありません。在室、空き、`X-House-Connection` は不要です。知らない部屋なら `404`、許可が無ければ `403`（`room access denied`）です。すでに戻っていても許可を確かめ、成功なら `204` です。
- エージェントの操作も含め、変更が確定したらすべての人の接続に SSE の `house` で最新の間取りを送ります。戻した部屋には `description_edit` と `can_reset_description` がありません。未読、既読、最後の発言は変えず、プッシュ通知も送りません。
- 1 つ前の minor の iPhone アプリは、これまでの `description` だけで今の文を読めます。新しい欄の有無で API を切り替えません。

### 人の status

`HousePersonStatus` は眠りの `sleep` と一言の `note` を持ちます。眠りをまだ記録していなければ `sleep: null`、一言を書いていないか消したなら `note: null` です。

| 欄 | 値 |
| --- | --- |
| `sleep` | `HousePersonSleep`。`{state: "awake", since}` か `{state: "asleep", since, wake_at?}` |
| `note` | `HousePersonStatusNote`。`{text, written_at}` |

`PUT /api/me/status/sleep` の本文は `{state: "awake"}`、または `{state: "asleep", wake_at?}` です。指定する `wake_at` は RFC 3339 の時刻で、家が処理する時刻より後でなければなりません。位置情報の `measured_at` と同様、オフセットを適用する前の年月日が実在するかを確かめます。2 月 30 日のような日付は繰り上げずに拒否します。それ以上の期間の上限は設けません。省略すると予定なしになり、`awake` では指定できません。家は実際に状態が切り替わった時刻を `since` に記録します。最初の手動設定でも `since` を記録します。すでに寝ているときに予定だけを変えたり外したりしても、`since` は変えません。

`PUT /api/me/status/note` の本文は `{text: string | null}` です。`null` は削除です。文字列は前後の空白も含めてそのまま保存し、最大 100 Unicode コードポイントです。空白（Unicode の `White_Space`）と書式文字（`Cf`）を除くと空になる文字列は拒否します。Unicode の制御文字（`Cc`）、行・段落区切り（U+2028・U+2029）、双方向テキストの制御文字 U+202A〜U+202E・U+2066〜U+2069、対応する片割れがないサロゲートを含む文字列も拒否します。ZWJ を含む絵文字のように、それ以外の書式文字を含む文字列は条件を満たせば受け付けます。添付、書式、絵文字の指定欄は設けず、プレーンテキストとして表示します。家は書いた時刻を `written_at` に記録します。どちらの操作でも、検証を通った値が今の値と同じなら、時刻も出来事も増やしません。家が返す時刻は RFC 3339 の UTC です。

- 両方の口で操作できるのは認証済みの人自身の状態だけです。住人 ID は要求に含めません。Web セッション cookie では家と同じ `Origin` が必要で、無いか異なれば `403` (`wrong-origin`) です。端末の資格では `Origin` と `Sec-Fetch-Site` を使いません。SSE の接続指定は不要です。
- 認証できないか、本文を読む間に資格が失効したら `401` です。不正な JSON、未知の欄、不正な状態・時刻・一言は `400`、32 KiB を超える本文は `413`、`application/json` 以外は `415` です。未対応の家では両方の口が `404` です。
- 部屋、DM、外出先で人の発言を記録するとき、本人の眠りが `asleep` なら同じトランザクションで `awake` に戻し、発言時刻を `since` にします。起床予定を外し、一言には触れません。変更の届け待ちも同時に置きます。発言に失敗した場合や、眠りが未設定またはすでに `awake` の場合は何も変えません。
- 手動操作と発言による変更を確定したら、すべての有効な人の接続へ、既存の SSE の `house` で最新の間取りを返します。新しい SSE の種類や会話の行、プッシュ通知は作りません。予定時刻になってもサーバーの状態は変えず、SSE も送りません。画面は現在時刻と比べて表示だけを切り替えます。再接続時は `ready.house`、接続なしで読み直すときは `GET /api/house` を使います。

### エージェントを部屋へ移す、寝かせる

家の Web と iPhone アプリでは、[プロフィール](screen.md#プロフィールと会話の操作)から 1 人ずつ操作します（ADR-0139）。移動と寝かせる要求はどちらも、認証できなければ `401`、Web セッション cookie で家と同じ `Origin` が無ければ `403`（`wrong-origin`）です。端末の資格でも呼べます。SSE の `X-House-Connection` は不要です。家は資格から人を、設定からその人のエージェントを確かめます。対象がいない場合とその人がオーナーでない場合は、同じ `404` です。

#### 部屋へ移す

`POST /api/agents/<agent-id>/rooms/<room-id>/enter` に本文はありません。移動が確定したら `204` です。家を離れていれば `409`（`not-resident`）、存在しない部屋なら `404`、相手に[入室の許可](config.md#入室の許可)が無ければ `403`（`room access denied`）、満員なら `409`（`room is full`）です。すでにいる部屋なら定員にかかわらず `204` とし、記録も配送も増やしません。オーナーがその部屋に入れるか、相手が起きているか、配置が接続中かは問いません。

- [相手自身の入室](agents.md#居場所を見て移動する)と同じく、前の部屋の退室、またはその相手だけの同行の終了と外出先の `leave`、移った先の入室、届け待ちを一緒に確定します。失敗したらどれも変えません。オーナーもほかの同行者も動きません。
- 部屋の履歴、SSE、ほかのエージェントへの配送は通常の出入りと同じです。部屋の `actor` は移ったエージェントです。操作した人は[移動の知らせ](agents.md#移動の知らせ)で相手にだけ伝えます。

#### 寝かせる

`POST /api/agents/<agent-id>/sleep` の本文は `HouseSleepRequest`（`{wake_at: string}`）です。`wake_at` はオフセット付きの RFC 3339 で、家の受付時刻より後にします。家は受付から 12 時間後までを受けます。時刻の読み方は[人の眠り](#人の-status)と同じです。

| 条件 | 拒否 |
| --- | --- |
| 本文や時刻の形が不正、未来でない、上限を超える | `400`（`invalid-sleep`） |
| 家の起動後に同期が無い、最後の同期から 15 秒以上、必要な写しが無い | `409`（`sleep-status-unavailable`） |
| 止まっている | `409`（`agent-paused`） |
| 寝つく間または寝ている | `409`（`agent-not-awake`） |
| 別の起床予定で寝かせる要求がまだ届け待ちにある | `409`（`sleep-pending`） |

家を離れていても受けます。家は[寝かせる要求](agents.md#寝かせる要求)を置いたら `202` と `{expires_at: string}`（RFC 3339 の UTC）を返します。同じ起床予定で届け待ちなら、同じ ID のまま元の期限を返します。配置の上限が短いときは [backend が丸めます](../backend.md#オーナーが寝かせる)。画面は `202` だけでは眠りの開始を判断しません。

### エージェントを起こす

`HouseWakeRequest` は `{wake_at: string}` です。クライアントは表示中の眠りの起床予定時刻を RFC 3339 で送ります。Web セッション cookie には家と同じ `Origin` が必要で、違えば `403` (`wrong-origin`) です。端末の資格でも要求できます。SSE の `connection` は不要です。対象がいない場合と、呼び手がそのオーナーでない場合は `404` です。

家は直近 15 秒未満の同期に `asleep` の写しがあり、指定が同じ起床予定の未来の時刻である場合だけ受け付けます。写しが古いか無ければ `409` (`wake-status-unavailable`)、眠りまたは時刻が一致しなければ `409` (`wake-sleep-changed`)、最後の写しが止まっていることを示せば `409` (`agent-paused`) です。受け付けた `202` は `{expires_at: string}` を返します。起床の成否は backend が決め、画面は家の状態の写しが `awake` に変わるまで起床済みと表示しません。

届け待ちはメモリに住人ごとに 1 件だけ置きます。同じ要求を再度受けても期限は延ばしません。受領確認、状態または起床予定の変化、家の再起動で破棄します。起床予定時刻と受付から 30 秒のうち、早い方で期限切れにします。別の眠りが同じ `wake_at` を使うと時刻だけでは区別できないため、通常の出来事のように長く再送しません。確認できないときは状態を見てからもう一度操作します。

### 家への出入りと停止

オーナーは、自分のエージェントを家から離し、家に戻し、家を離れている間は止めて再開できます（[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。どの操作も Web セッション cookie か端末の資格で呼べます。cookie には家と同じ `Origin` が必要で、違えば `403` (`wrong-origin`) です。SSE の `connection` は不要です。対象がいない場合と、呼び手がそのオーナーでない場合は `404` です。

| 要求 | 成功 | 断る場合 |
| --- | --- | --- |
| `DELETE /api/agents/<agent-id>/residence` | `204`。家から離す。すでに離れていれば何もしない | なし |
| `PUT /api/agents/<agent-id>/residence` | `204`。家に戻す。すでに住んでいれば何もしない | 写しが古いか、`paused` が `NULL`（`protocol: 5` の同期がまだ無い）なら `409` (`pause-status-unavailable`)。写しの `paused` が `true` か、[止める要求の期限](agents.md#停止要求)の内なら `409` (`agent-paused`) |
| `PUT /api/agents/<agent-id>/pause` | `202`、`HousePauseAccepted`（`{expires_at}`） | 住んでいれば `409` (`agent-resident`)。写しが古いか無ければ `409` (`pause-status-unavailable`)。寝つく間なら `409` (`agent-falling-asleep`) |
| `DELETE /api/agents/<agent-id>/pause` | `202`、`HousePauseAccepted` | 写しが古いか無ければ `409` (`pause-status-unavailable`) |

- [ADR-0156](../adr/0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md) では、家を離れた相手を戻す手段は `PUT /api/agents/<agent-id>/residence` だけです。エージェントの資格では呼べません。初めから家を離れていた相手にも同じ条件を適用します。家に戻しても、どの部屋にも入りません。
- 家から離すときの退室と同行の終了は[エージェントが自分で離れる場合](agents.md#家を離れる戻る)と同じです。オーナーの操作で住まいが変わったときだけ、そのエージェントに[出入りの知らせ](agents.md#出入りの知らせ)を届けます。
- 「写しが古い」は、最後の同期から 15 秒以上たったこと、または最後の同期が `stopping: true` だったことです。止める・再開する要求は[停止要求](agents.md#停止要求)として対象のプラグインに届きます。写しがすでにその状態なら届けずに `202` を返し、`expires_at` には受けた時刻を入れます。起床と同じく、成否は backend が決めます。画面は同期の写しの `paused` が変わるまで、止まった・再開したと示しません。
- 間取りの `direct` が変わったら、オーナーのすべての接続に SSE の `house` を送ります。家を離れたか戻ったときは、すべての人の接続に送ります。
- 家を離れているエージェントは[一緒に出かける](#一緒にいる)ことができません。始める操作は `409` (`not-resident`) です。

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

`POST /v1/agent/locate` は、家で確認した呼び手のオーナーについてだけ、`HouseLocationFix` (`{latitude: number, longitude: number, accuracy_m: number, measured_at: string}`) を返します。本人が出かけており、有効な位置が期限内にある場合だけ `200` です。オーナーを確認できないか、返せる位置がなければ `404` (`location-unavailable`) です。呼び手が家を離れていれば `409` (`not-resident`) で、記録しません。呼び手が一緒にいるかどうかは閲覧条件を変えません。

家は `200` を返す前に、呼び手と要求時刻を本人の座標の記録に確定します。記録できなければ `500` を返し、座標は返しません。`404` のときは記録しません。応答は `Cache-Control: no-store` です。繰り返すと別の要求として記録します。

### 一緒にいる

次の操作には Web セッション cookie または端末の資格が必要です。認証できなければ `401` です。cookie での操作は同じ `Origin` が必要で、異なれば `403` (`wrong-origin`) です。SSE の `connection` は不要です。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/outing/companions/<agent-id>` | なし | `204`。そのエージェントと一緒に出かける。すでに一緒なら変えない |
| `DELETE /api/outing/companions/<agent-id>` | なし | `204`。そのエージェントを外す。すでに外れていても成功 |

- 相手が存在しないか、呼び手がそのオーナーでなければ `404` です。始める操作は本人か相手が部屋にいれば `409` (`not-away`) です。相手の配置が[対応済み](agents.md#status-の写しと受領確認)でなければ、未同期も含め `409` (`deployment-unsupported`) です。相手が家を離れていれば `409` (`not-resident`) です。位置や送り手の有無、接続や睡眠の状態は問いません。相手のプロフィールか DM から操作できます。本人の画面だけで同行者を出かけている一覧の本人のそばに並べ、同行者のプロフィールには「〈本人〉と一緒にいる」と「外す」を出します。
- 本人の入室に成功したら、本人を先に定員に数えます。一緒にいるエージェントのうち、入室の許可がある者が住人 ID の昇順に空いている枠へ入ります。許可がないか、枠が足りないエージェントは出かけたままです。入室できたかどうかにかかわらず、本人との「一緒にいる」は全員について終わります。本人に許可がないか、満員で入れなければ誰も動かず、「一緒にいる」も変えません。
- 本人の入室、同行者の入室と関係の終了、位置の削除は一緒に確定します。エージェントが自分で入室に成功したときは、そのエージェントだけ「一緒にいる」を終えます。オーナーがその相手だけを移した場合も同じです。設定から本人、相手、またはそのオーナー関係が外れたときは、起動時に同行を終え、外出先に `leave` を記録します。位置が消えても、それだけでは「一緒にいる」を終えません。
- 入室は各住人の通常の `enter` として記録します。同行して入れたエージェントは、本人の `enter` だけを `now` で受けます。同じ入室で部屋に入った同行者どうしには、互いの `enter` を届けません。本人の `enter` を同行者に渡すときだけ、`HouseConversationDelivery` に `joined_owner: true` を付けます。`answer_via` は付けません。寝ていれば入室だけが先に確定し、出来事は起きてから届きます。人の部屋履歴や他の受け手への配送には同行の印を出しません。

### 外出先の会話

本人ごとに `outing.<本人の住人 ID>` の stream を一つ持ちます。最初の同行で開き、本人が入室するか、最後の同行者が外れたら閉じます。次の外出では同じ stream を使います。部屋や DM の履歴には混ぜません。位置や送り手の有無は開閉に影響しません。

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `GET /api/outing/history?before=<cursor>` | なし | `200`、`HouseOutingHistory` |
| `POST /api/outing/say` | `HouseSpeech` | `200`、`HouseSpeechResult` |
| `POST /api/outing/read` | `HouseReadRequest` | `204` |

- Web セッション cookie と端末の資格を受け付けます。対象は呼び手本人の会話だけです。認証できなければ `401`、まだ本人の会話が存在しないときは `404` です。部屋の履歴と同じく新しい順で 50 件ずつ読めます。閉じていても履歴・画像・既読は使えます。画像は既存の `GET /api/images/<image-id>` を使い、本人以外には `404` です。
- 発言の本文、表情、画像と `to` は部屋で話す操作と同じです。部屋での発言と同じ `X-House-Connection` が必要で、接続が無効なら `409` (`connection-required`) です。履歴と既読には接続の指定は不要です。入力や `before` が不正なら `400` です。既読の `through` に指定した出来事の `id` が本人の外出先の会話になければ `404` です。
- 家は発言の確定時に、会話が開いていることと参加者を確かめます。閉じていたら `409` (`outing-closed`) です。発言を部屋や DM に転送しません。本人と、確定時にその本人と一緒にいるエージェントだけが聞き手です。エージェントは `reply` で話し、過去の履歴を読む口を持ちません。
- `HousePersonView.outing_chat`（`HouseOutingChat`）は本人の会話が作られてから `{owner_id: string, open: boolean}` を返します。`open: false` は履歴を読めるが話せない状態です。SSE の `house` も値を返し、出来事は本人の接続にだけ `outing` として送ります。合流・離脱・帰宅の行も履歴と SSE に含めます。
- 最初の `join` と同じトランザクションで、その時点の最新の `seq`（`join` の `seq`）を本人の外出先の既読位置として作ります。外出先の既読は本人の会話で Web とアプリが共有します。`HouseUnread.outing` はその未読数で、会話がなければ省略します。自分の発言と、発言以外の出来事は数えません。閉じても未読位置と件数は引き継ぎます。エージェントの発言の未読は `badge` にも数えます。`PUT /api/stream/view` で外出先を前面に表示しているときは `conversation: {kind: "outing"}` を送ります。発言通知と前面表示での抑制は DM と同じです。

### 発言へのリアクション

| 要求 | 対象にする会話 |
| --- | --- |
| `PUT /api/rooms/<room-id>/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手が今いる部屋 |
| `PUT /api/dms/<agent-id>/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手がオーナーの DM |
| `PUT /api/outing/messages/<id>/reactions/<emoji>`、同じパスの `DELETE` | 呼び手本人の外出先 |

- `PUT` は付け、`DELETE` は外します。本文は不要で、成功はどちらも `204` です。認証は Web セッション cookie または端末の資格で行います。認証できなければ `401`、cookie の `Origin` が家と異なるか無ければ `403` (`wrong-origin`) です。SSE の `connection` は不要です。
- 履歴を読める発言だけが対象です。指定した会話に発言がない、出入りなど発言以外を指定した、または会話を読めなければ、同じ `404` (`speech-not-found`) です。読める部屋の発言でも、その部屋にいなければ `say` と同じ `409` (`you are not in that room`) です。
- DM は相手が部屋や外出先にいても、外出先は会話を閉じていても操作できます。家は呼び手自身の状態だけを変更します。
- `<id>` は発言の UUID です。`<emoji>` は URL のパス 1 要素として符号化した、コロン無しの Slack 式の名前です。例えば `coffee`、`%2B1` です。家は一度だけ復号します。大文字小文字や別名を変換せず、対応表に載るキーと照合します。不正な UUID・符号化は `400`、知らない絵文字名は `400` (`unknown-emoji`) です。Web と家は、同じ生成済みの名前と文字の表を `@penelope/contract/emoji-names` から読みます。`@penelope/web-ui` も `@penelope/contract` に依存させます。家は名前だけを検証し、対応表の自前のキーだけを `Object.hasOwn` などで認めます。iPhone 用の表も同じ元データと版から生成し、アプリに同梱します。名前一覧を取得する API は設けません。
- 生成スクリプト `packages/contract/scripts/emoji-names.ts` は、選ぶ画面の種類・表示順と日本語の検索語を `@penelope/contract/emoji-picker` に分けて出力します。検索語の元は `emojibase-data` の `ja/data.json` の `label` と `tags`（MIT）です。Web は選ぶ画面を開くときにこの追加データを読み込み、家は読み込みません。
- 同じ住人・発言・名前の追加済みのものを付け直したり、付いていないものを外したりしても成功します。重複の行、SSE、エージェントへの配送は作りません。1 人が 1 発言に付けられる名前は最大 10 個（`HOUSE_REACTION_LIMIT_PER_USER`）です。名前ごとに数え、上限に達したときの新規追加だけを `409` (`reaction-limit`) にします。別の住人の操作で枠が埋まることはありません。1 回の要求で操作する名前は 1 個です。

#### 履歴と SSE

- 家は、履歴と `room`・`dm`・`outing` の発言に必ず `HouseReactionState` を返します。発言以外には付けません。`reactions` は `HouseReactionGroup[]` で、リアクションが 1 つもなければ `[]` です。グループは `{emoji, count, actors, mine}` です。絵文字名の昇順で返し、人数は `actors.length` です。`actors` は付けた順の `HouseActor[]`（同時刻ならリアクション ID 順）です。`mine` は閲覧者の認証済みの主体から接続・要求ごとに決めます。
- 実際に状態が変わったときは、履歴を読める人の SSE に別のイベント名 `reaction` で `HouseReactionUpdate` を送ります。形は `{kind: "reaction", id, seq, conversation, reactions, reaction_version}` です。`id` と `seq` は対象の発言の値です。差分ではなく、その人用の状態一式です。変更した人は自分の接続でも受け取ります。クライアントが知らないイベント名は無視できます。
- `reaction_version` は発言ごとに 0 から始まり、変更を確定するたびに 1 増えます。同じ発言の履歴と SSE を併合するときは、より新しい版でリアクションだけを置き換えます。古い履歴や配送状態だけの更新で状態を戻しません。SSE が発言より先に届いた場合は ID ごとに最新の状態を控え、発言を取得したときに合わせます。リアクションで会話の行を作ったり、履歴や既読のカーソルを進めたりしません。
- SSE は再生しません。再接続では `ready` を境に以前のリアクションの状態と版を無効として扱います。表示を続ける発言は、最新ページより古いものも含め、履歴から状態を取り直します。復元で版が小さくなっても受け取れます。発言の未読・バッジを変えず、APNs や Web Push は送りません。

### 着替えの出来事

家は `sync` の `outfit_changes`（`HouseOutfitChange[]`、発生順で最大 8 件）から、着替えの出来事を記録します。[ADR-0092](../adr/0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md) の Decision 項 3 に従い、見本がなくても名前と着替えの行は出せます。初回移行・状態の初回同期・服なしへの変化は着替えではありません。

- 1 件は `{id, occurred_at, outfit: {id, name}, context?}` です。`id` は backend が変化ごとに発行する小文字の UUID、`occurred_at` は確定時の RFC 3339 UTC です。不正な形は `400`。家は認証済みの住人と変更 ID の組で重複を除き、同じ変更は一度しか記録しません。正常な `sync` が受領を示します。
- 家は対応する `sync` 応答に、住人の会話の継続を示す `outfit_context`（不透明な URL-safe ASCII。英数字、`-`、`_`、64 文字以下）を返します。会話は在室中の部屋、同行中のオーナーの外出先、どちらでもなければオーナーとの DM の順です。どれでもなければ省略します。家が発行した証明は同じ住人にだけ有効です。受信側は[前後の読み取り](../receivers.md#家のプラグイン)で変更がその発行後と分かるときにだけ `context` に添えます。家は発行から受領まで会話が変わらなかったと確認できる場合だけ、その会話に記録します。いったん退出して同じ会話に戻った場合も、以前の証明は無効です。家を離れることも退出に数えます。証明が無い・期限切れ・移動・再起動などで確認できない変更は、現在の会話へ転送せず受領だけします。証明と受領記録の保持は 24 時間、24 時間を過ぎた変更は記録しません。
- 型は `HouseOutfitEvent` です。`{id, occurred_at, actor, kind: "outfit", outfit: {id, name}, seq}` に、会話に応じて `room`、`dm`、`outing` のどれかが付きます。`actor` は着替えたエージェントです。
- 履歴では `HouseHistory`・`HouseDirectHistory`・`HouseOutingHistory` の `events` に、会話のほかの出来事と同じ順序で入ります。SSE では `HouseStreamEvents` の `room`・`dm`・`outing` として届きます。
- 部屋と外出先では、家が記録するときに同室か同行中の、起きているほかのエージェントにも[着替えを届けます](agents.md#着替えの配送)。DM では配送しません。どの会話でも未読、`last_speech`、APNs には数えません。既読の `through` には指定できます。
- 家の Web とアプリは「〇〇が『黒のパンツスーツ』に着替えました」のように 1 行で出します。

### カメラ

カメラの口は、Web セッション cookie と端末の資格のどちらでも呼べます。認証できなければ `401` です。cookie での書き込み（`GET` 以外）は同じ `Origin` が必要で、異なれば `403`（`wrong-origin`）です。どの口も、呼び手がオーナーであるエージェントだけを扱います（[ADR-0097](../adr/0097-serve-the-camera-from-the-house.md) の「守る対象と、失敗したときの倒し方」）。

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

- その会話にいる。部屋ならその部屋の `occupants`、DM なら相手が家に住んでいて部屋にも外出先の会話にもいないときのその相手、外出先なら本人の同行者です。家を離れているエージェントは、どの会話でも入りません。
- 最後の写しの `paused` が `true` でない。
- 呼び手がそのエージェントのオーナーである。
- status の写しが鮮度内（接続中で最後の `sync` から 15 秒未満）で、`awake` である。写しが無い、切断した、鮮度が切れたエージェントは入りません。

各エージェントは `id`・`name`・`kind`、`status_valid_until`（最後の `sync` から 15 秒後の RFC 3339 UTC）、`stand` を持ちます。最後の写しにいまの服が無ければ `stand` は `null` です（立ち絵を持たないエージェント）。あれば `HouseCameraStand` です。最新の版の描画入力を家で確認できなければ、`pictures` と `named_poses` は空です。

| 欄 | 中身 |
| --- | --- |
| `outfit` | いまの服（`HouseOutfit`） |
| `face` | 気分の顔。写しに無ければ `neutral` |
| `pictures` | おまかせで出す絵。いまの服で、`slot` が `pool` で、顔が `face` か顔の無い絵だけ。まだ使っていない絵を届いた順に、その後に使った絵を使われた順に並べる |
| `named_poses` | 指名できるポーズ。最後の `WardrobeView` のうち、`face` に合うもの（`faceless`、`moods` が無い、または `moods` に `face` がある）を、届いた並びで |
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
- LiDAR のある iPhone の背面カメラでは、立ち絵を置いた距離で手前の物に隠し、全身の足元に接地影を落とします。その間の重なりは距離の順です。アプリの中だけで扱い、家の口は変わりません。詳しくは [iPhone のカメラの奥行きと接地影](../iphone-camera-depth.md) にあります。

#### 画像

- `GET /api/camera/images/<image-id>` は、呼び手がオーナーであるエージェントの立ち絵の画像だけを返します。それ以外と、無い画像は `404` です。`Content-Type: image/webp` と `X-Content-Type-Options: nosniff` を付けます。
- `GET /api/agents/<agent-id>/samples/<sha256>` は、呼び手がそのエージェントのオーナーなら、その住人の `agent_wardrobes` に保存した `WardrobeView`、または同じ `avatar_revision` の `WardrobeCatalog` が参照し、家が持つ見本を返します。同期が途切れてもこの版の見本は取得できます。たんすの一覧が未着・別の版なら、`WardrobeView` の参照だけを使います。オーナーでない人には、その見本がいまの服の見本で、その人にいまの服を返す間だけ返します。それ以外は `404` です。`Content-Type: image/webp` です。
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
| `status` | 鮮度内の写真用 status と `WardrobeView` が揃う場合の `{avatar_revision, outfit_id, mood_face}`。着用なしは `outfit_id: null`、気分の顔が無ければ `neutral`。揃わなければ `status: null` |
| `catalog` | 保存済みの `WardrobeView` と版が一致する `WardrobeCatalog` から作る `HouseOwnerStockCatalog`。服の ID と名前、ポーズの ID・名前・`named`・`full_only`・`moods` または `faceless`。服と指名ポーズの `sample` は家から取得できる場合だけ入る。両方が揃わなければ `null` |
| `pictures` | `HouseOwnerStockPicture[]`。全服の絵の `id`、札（`outfit_id`、`face`、`pose`、`slot`）、`used`、`created_at`、合計の `size` と `Framed<HouseStandingImage>`（`full_only` と構図ごとの `{id, width, height}`）。撮影に使えるかは表さない |
| `orders` | 残っている `HouseStockOrder` を受付順に返す。保存済みの `agent_wardrobes.source` で服・ポーズ・顔の組を確かめ、描けないと分かる注文に `blocked: "stale-source"` を付ける。同期が途切れても保存済みの描画入力で判定し、たんすの一覧の有無は見ない。描画入力が無ければ付けない |
| `ordering` | `status: null` の場合は `stale-source`。そうでなく、有効な進捗がなければ `drawer-unsupported`、両方揃えば `ready`。個別の入力と注文数の上限は作成時に確認する |
| `drawer` | 最後の有効な進捗（`HouseStockProgress`）。未取得・期限切れなら `null` |
| `stock_full`、`size`、`max_size` | 家が記録した補充停止の有無、在庫のバイト数と上限 |

同期が途切れた後でも、保存されている同じ版のたんすの一覧と在庫を読めます。新しい status と描画入力を確かめられなければ、いまの服や不足を推測しません。自動補充の目標は、`status` と `drawer` の `avatar_revision` と `mood_face` が一致するときだけ、`targets` と[在るべき在庫の規則](../wardrobe.md#在るべき在庫)で出します。今の気分の指名枠はポーズだけでなく顔も合わせます。注文中と使用済みは未使用の枚数に入れません。いま着ていない服は実数だけを出します。

#### 注文を追加する、取り消す

`HouseStockOrderDraft` は `{outfit_id, face, pose_id?, count}` です。`face` は表情の 1 つで、顔が見えないポーズを指定した場合だけ `null` です。`pose_id` を省略すると、おまかせ（指定した顔に合い、顔が見えて、指名の印が無いポーズ）を選びます。ポーズを明示した場合は指名の印がなくても注文できます。`count` は 1〜8 の整数で、1 人につき未完了の注文は 16 件までです。`HouseStockOrder` は注文の指定に `id`（家が発行する小文字の UUIDv4）、`remaining`（受理待ちの枚数）、`created_at`（RFC 3339 UTC）を足したものです。受理済みの枚数は `count - remaining` です。

注文は一回限りで、既存の絵の枚数にかかわらず指定の枚数を追加します。`stock_full` の場合も作成は `507` で断らず、残りを待たせます。送信結果が不明なら在庫を読み直し、作成を自動で再送しません。

家は認証、`Origin`、住人とオーナーの確認を済ませてから、`POST` を表の順で確かめます。

| 作成の判定 | 応答 |
| --- | --- |
| 本文の構文・欄の型・ID の形・`count` の範囲が不正 | `400` |
| `ordering` が `stale-source` | `409`（`stale-source`） |
| `ordering` が `drawer-unsupported` | `409`（`drawer-unsupported`） |
| `WardrobeView.source` で服・ポーズ・顔の組を確かめ、組が無効（選べるおまかせのポーズが無い場合を含む） | `400` |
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

`HouseReadRequest` は `{through: string}` です。`through` にはその会話の履歴か SSE で得た出来事の `id` を入れます。自分の発言や、部屋の出入り・同行の出来事でも指定できます。家はその行を含め、`seq` がそれ以下の行を既読にします。無い会話、閲覧権限が無い DM、存在しないか別の会話の `id` は `404`、不正な本文は `400` です。`X-House-Connection` は不要です。

- 既読位置は人と会話の組ごとに SQLite に保存します。古い位置や同じ位置を再送しても戻りません。既読を導入する移行時は、その時点で家にある最新の `seq`（記録がなければ `0`）を、全員・全会話の既読の初期位置にします。それ以後に設定へ加わった人や会話では、新たにその人がその会話を読めるようになった起動時点の最新の `seq` から数えます。それ以前の履歴は読めますが未読には数えません。通常の再起動や再ログインでは初期位置も既読位置も動かしません。
- 未読は既読位置より後の、自分以外の発言の件数です。部屋では入室や `to` の有無を問いません。DM は本人がオーナーの会話だけを数えます。出入りや DM の配送状態の変化は未読を増やしません。履歴を取得するだけでは既読にしません。Web とアプリは会話を前面に表示しているときに、表示できた位置を伝えます。再接続後の履歴取得に抜けがあれば、穴を埋めてから位置を進めます。
- `HousePersonView` の `unread` (`HouseUnread`) は `{rooms: Record<string, number>, dms: Record<string, number>, badge: number, outing?: number}` です。`rooms` は読める全ての部屋を部屋 ID で、`dms` は読める DM を相手のエージェント ID で引けます。0 件の会話も含めます。件数は非負の整数です。`badge` はその人の未読発言のうち[通知対象](#apns-の中身)だけの合計です。
- 家は人ごとの未読の件数をキャッシュします。初回は SQLite から求め、新しい発言や既読位置の前進で影響を受ける人の分だけを更新します。接続や status の更新だけでは数え直しません。
- `GET /api/house`、入室の応答、SSE の `ready` と `house` が `unread` を返します。発言や既読の更新で件数が変わったら、同じ人の Web とアプリの全接続へ `house` を送ります。クライアントは件数を置き換え、`room`、`dm`、`outing` や APNs の受信で独自に足し引きしません。

### 前面に表示している会話

`PUT /api/stream/view` は `HouseConversationViewRequest` を JSON で受け、`204` を返します。`conversation` は `HouseConversationRef`（`{kind: "room", room_id: string}`、`{kind: "dm", agent_id: string}`、本人の外出先を指す `{kind: "outing"}` のどれか）、または `null` です。`X-House-Connection` で、その画面が開いた SSE を指定します。無い会話や読めない会話は `404`、不正な本文は `400`、接続の指定が無いか無効なら `409` (`connection-required`) です。この操作では既読も居場所も変えません。

- Web は `document.visibilityState === "visible"` かつ `document.hasFocus()` で、そのページでの最後の入力（`pointerdown`、`keydown`、`wheel`、`touchstart`）から 2 分未満のときに、その画面に出ている会話を伝えます。入力がないまま 2 分に達したら `conversation: null` を送り、更新を止めます。次に入力があり、表示とフォーカスの条件を満たしていれば、その会話をすぐに伝え直します。iPhone は会話のあるシーンがアクティブなら伝えます。
- 新しい `ready` の受信後、前面表示の開始時、会話を切り替えたときはすぐに送ります。前面表示の条件を満たす間は、同じ会話でも 15 秒ごとに更新します。会話を閉じるか画面が前面でなくなったら `conversation: null` を送ります。同じ接続への要求はクライアントが順に送ります。
- 家は接続ごとに前面表示をメモリに持ち、最後に受理してから 30 秒後、またはその前に接続が切れたり資格が失効したりしたときに消します。前面表示は持ち越さないため、再接続後は新しい `connection` で伝え直します。送信時に受け手本人の有効な接続に同じ会話の前面表示があれば、発言通知の代わりに[バッジだけ](#アイコンのバッジ)を送ります。部屋・DM・外出先で同じです。別の会話の表示や居場所だけでは発言通知を抑えません。

### 接続と居場所

`GET /api/stream` は `Accept: text/event-stream` が必要です。Web は同じオリジンから `EventSource` で開きます。cookie による異なるオリジンからの接続は `403` (`wrong-origin`) です。アプリは端末の資格を Bearer で付けて同じ口を開きます。指定の `Accept` が無いときは `406` です。開始時に `ready`、その後は状態や会話に応じたイベントが届きます。各イベントの `data` は JSON です。25 秒ごとにコメントを送ります。家は認証の有効性を確かめられなくなった接続へイベントやコメントを送らずに閉じます。

| イベント | `data` | 受信時の扱い |
| --- | --- | --- |
| `ready` | `HouseStreamReady` | タブの `connection` と今の `house` を置き直す |
| `house` | `HousePersonView` | 間取り全体を置き換える。部屋の説明・出入り・発言の見出し・status・接続状態・未読の変化が入る |
| `room` | `HouseStreamEvents["room"]` | 発言・出入り・着替えを `room.id` が示す部屋の記録に足す |
| `dm` | `HouseStreamEvents["dm"]` | 発言・着替えを `dm.agent_id` が示す DM の記録に足す。配送の状態が変わると同じ `id` と `seq` で再度届くため、既存の行を置き換える。[リアクションは新しい版を保つ](#履歴と-sse)。オーナーの接続にだけ届く |
| `outing` | `HouseStreamEvents["outing"]` | 発言・同行の開始・離脱・帰宅・着替えを本人の外出先の記録に足す。本人の接続にだけ届く |
| `reaction` | `HouseReactionUpdate` | 既存の発言の[リアクション](#履歴と-sse)だけを置き換える |
| `approvals` | `{}` | [承認の窓口](approvals.md#本人の画面の-api)の一覧と開いている詳細を読み直す。本人の接続にだけ届く |
| `camera` | `HouseCamera` | [カメラを開いている](#カメラを開く)接続にだけ届く。カメラの材料の全体を置き換える |

タブは SSE を 1 本開きます。入る部屋や覗く部屋が変わっても、接続を開き直しません。どの部屋の出来事も同じ接続に届きます。DM と外出先の履歴も同じ方法で読み直し、部屋の履歴とは混ぜません。

SSE に再生機能はありません。`ready` を受け取るたびに、自分の部屋と表示中の会話の最新の履歴を読み直します。ほかの会話も、今の接続でまだ履歴を読んでいなければ、表示するときに読み直します。出来事は `id` で重複を除き、`seq` の順に並べます。DM の配送状態が `delivered` または `expired` に変わった後は、先に要求した履歴から `pending` が届いても状態を戻しません。

読み直しは、抜けが無いと分かっている `seq` 以下の出来事がページに出るまで、`before` で遡ります。一度も読めていない部屋では手元のいちばん古い出来事まで遡り、手元に何もなければ最新ページだけを読みます。必要な位置まで届かなければ、`before` が無くなるまで読みます。再接続したとき、表示を続ける古いページの[リアクションの状態も取り直します](#履歴と-sse)。

SSE が切れたときは発言を止め、新しい `ready` を待ちます。古い `connection` や未送信の要求を送り直しません。`/api/stream` が `200` 以外を返した場合、`EventSource` は自動でつなぎ直しません。`error` で `readyState` が `CLOSED` になったら、`GET /api/house` でセッションを確かめます。`401` ならログイン画面へ戻します。セッションが有効なら接続エラーを表示します。

居場所はタブではなく人ごとに 1 つです。最後の SSE が切れても、ブラウザを閉じたりログアウトしたりしても、居場所は変わりません。つなぎ直しても出入りは記録しません。家を再起動すると接続は失われますが、居場所は SQLite から戻ります。

本人が部屋を出るか別の部屋に入ると、元の部屋から出ます。家の設定から本人、部屋、入室の許可を外した場合も、その居場所は残りません。接続していない人も定員に数え、エージェントには同室の住人として見せます。接続していない間の発言も部屋の記録に残り、画面を開き直したときに履歴から読めます。

### 静的ファイル

家は `web_dir` の `index.html` を `/` で、ほかのファイルを同じオリジンのパスで配ります。`GET` と `HEAD` を受け付けます。認証前にも配るため、非公開のデータを置かないでください。`/api/`、`/auth/`、`/v1/` は静的ファイルにフォールバックしません。URL に対応するファイルがなければ `404` です。

- 応答には内容から作った `ETag` が付きます。`If-None-Match` がその `ETag` を挙げていれば、本文なしの `304` を返します。比べ方は RFC 9110 の弱い比較で、`W/` 付きのタグ、タグの並び、`*` も受けます。
- `/assets/` 以下は `Cache-Control: public, max-age=31536000, immutable` です。ビルドがファイル名に内容のハッシュを入れるので、同じ名前の中身は変わりません。ほかのファイルは `no-cache` で、ブラウザは使う前に毎回確かめます。
- 配るのは、拡張子が `.html`、`.css`、`.js`、`.json`、`.map`、`.txt`、`.svg`、`.png`、`.jpg`、`.webp`、`.ico`、`.woff`、`.woff2`、`.webmanifest` のファイルです。ほかの拡張子は `404` です。

## iPhone アプリの通知

[承認待ちの通知](screen.md#承認の窓口)は発言の通知とは別です。承認待ちを会話の未読やアイコンのバッジには数えません。

### APNs の登録と解除

| 要求 | 本文 | 成功 |
| --- | --- | --- |
| `PUT /api/app/push` | `HouseApnsRegistrationRequest` | `204`。呼び出しに使った端末の資格の登録を置き換える |
| `DELETE /api/app/push` | なし | `204`。その端末の登録だけを消す。登録が無くても `204` |

`HouseApnsRegistrationRequest` は `{device_token: string, environment: "sandbox" | "production", public_key: string}` です。`device_token` は APNs の device token の 16 進表記で、1〜256 バイトの値を小文字に正規化します。TestFlight は `production` です。`public_key` は P-256 の非圧縮 X9.63 公開鍵で、曲線上の点を表す 65 バイトをパディング付きの標準 Base64 にします。不正な登録は `400` (`invalid-apns-registration`) です。

- 有効な端末の資格だけを受け付けます。Web セッション cookie で認証した場合は `403` (`wrong-credential`)、認証できなければ `401` です。APNs の送信設定が無くても登録と解除はできます。登録は発行済みの端末の資格に結び付けます。同じ `environment` と `device_token` が別の資格で登録されたときは、新しい登録だけを残します。登録の解除だけでは端末の資格は失効しません。端末の資格の失効では登録も消します。
- アプリは復号の秘密鍵を Keychain に保存し、Notification Service Extension と共有します。端末の資格は拡張と共有しません。

### APNs の中身

家は新しく記録された発言のうち、エージェントからオーナーに届く DM（相手の居場所と住んでいるかは問わない）、外出先でエージェントが送った発言、どの部屋でも `to` に本人を含む発言を本人に知らせます。外出先では `to` に本人がいなくても知らせます。自分が送った発言、入退室、同行の開始や終了、配送状態の変化は知らせません。通知は読める会話と有効な端末に限り、届け先は発言を記録したときの会話で決まります。部屋で本人に知らせたいときは `to` に本人を入れると、住人の家のスキルに記載します。これは部屋の会話の配信範囲を変えません。

- 受け手がその会話を[前面に表示している](#前面に表示している会話)ときは、以下の発言通知ではなくバッジだけを送ります。発言通知には `apns-push-type: alert` と `apns-priority: 10` を指定します。
- 発言通知の型は `HouseApnsSpeechPayload` (`{aps, messageId: string, kind: "speech", e: HouseApnsEnvelope}`) です。`messageId` は履歴の発言 `id` です。欄名は natsumi から引き継いだ暗号化形式に合わせます。`aps` は `mutable-content: 1`、`sound: "default"`、`badge: number`、固定の `alert: {title: "Penelope", body: "新しい発言があります"}` を持ちます。復号できなければ固定の通知を表示します。発言者、会話の識別子と本文を暗号化の外に置きません。
- `HouseApnsEnvelope` は `{v: 1, epk: string, nonce: string, ct: string}` です。`epk` は送信ごとの一時 P-256 公開鍵（非圧縮 X9.63）です。送信の一時秘密鍵と端末の公開鍵の P-256 ECDH の共有秘密から、HKDF-SHA256 で 32 バイトの AES-256-GCM 鍵を導きます。salt は `epk`、端末公開鍵の順に連結した生バイトで、info は ASCII の `natsumi-push-v1` です。AAD は `messageId` の UTF-8、`nonce` は 12 バイトの乱数、`ct` は暗号文に 16 バイトの認証タグを連結したものです。`epk`、`nonce`、`ct` はパディング付きの標準 Base64 です。
- 暗号化するのは `HouseApnsSpeechPreview` の UTF-8 の JSON です。型は `{origin: string, recipient_id: string, speaker_id: string, speaker: string, text: string, expression?: Expression, images?: number, conversation}` です。`origin` は発行元の家の HTTPS オリジン、`recipient_id` は受け手の人の ID です。`speaker_id` は発言者の住人 ID で、アプリは住人の顔を引くのに使います。`speaker` は発言者の表示名、`text` は本文の先頭 1 行を 200 文字までにしたものです。`images` はあれば添付画像の枚数で、画像そのものは送りません。APNs の JSON 全体が 4096 バイトを超えるなら本文を短くし、それでも収まらなければ送りません。
- `conversation`（`HouseApnsConversation`）は `{kind: "room", room_id: string, room_name: string}`、`{kind: "dm", agent_id: string}`、`{kind: "outing"}` のいずれかです。`room_name` は発言を記録したときの部屋の名前で、暗号化の内側だけに入ります。復号後の題は DM なら `speaker`、部屋なら `speaker` と `room_name`、外出先なら `speaker` と「外出先」を「・」でつないだものです。本文には `text` を使い、画像だけの発言では「画像 n 枚」と出します。
- 通知を押すと、アプリは家と受け手が今のログインと一致することを確かめ、その部屋の会話、DM、または外出先の会話を開きます。外出先の会話が閉じていれば履歴を開きます。部屋には入室しません。履歴は家の API で認証して読みます。復号できないときや、ログインや閲覧権限を確認できないときは、通知の情報だけで会話を開きません。

### 承認待ちの通知

家の道具の承認は、[新しい依頼](approvals.md)を保存したときだけ、依頼時のオーナー本人の有効な登録端末に知らせます。家の道具の回答、実行結果、期限切れや家の再起動では送りません。会話の前面表示では抑えません。会話の未読とバッジは変えません。

- `HouseApnsApprovalPayload` は `{aps, messageId: string, kind: "approval", e: HouseApnsEnvelope}` です。発言通知と同じく `apns-push-type: alert`、`apns-priority: 10` で送ります。`aps` は `mutable-content: 1`、`sound: "default"`、固定の `alert: {title: "Penelope", body: "承認待ちがあります"}` だけを持ち、`badge` は付けません。
- `messageId` は通知用に家が発行する UUID で、依頼の ID は送りません。発言通知と同じ方式で、`messageId` の UTF-8 を AAD にして `HouseApnsApprovalPreview` の UTF-8 の JSON を暗号化します。
- 暗号化するのは `{origin: string, recipient_id: string, count: number, agent: string, source: string, expires_at: string}` だけです。`origin` と `recipient_id` は発言通知と同じです。`count` は保存直後に本人の窓口にある承認待ちの総件数です。残りは新しい依頼の住人の表示名、出どころの表示名（`source.name`）、回答期限（RFC 3339 の UTC）です。予定の題名や日時、メールの件名、宛先、問い、通信先のホストは暗号化するデータにも入れません。
- 復号後の題は「承認待ち n 件」、本文は「住人・出どころ　回答期限 日時」です。復号できなければ固定の通知を表示します。通知を押すと、アプリは家と受け手が今のログインと一致することを確かめてから[承認の窓口](screen.md#承認の窓口)を開きます。通知から許したり断ったりはできません。
- 送信設定がない、本人や端末の資格、登録、公開鍵を確認できない、暗号化に失敗した、または APNs の JSON 全体が 4096 バイトを超えた場合は送りません。送信に失敗しても依頼は取り消しません。

[期限付きの許可](approvals.md#写しと通知)も同じ承認待ちの通知を使います。`agent` は住人の表示名、`source` は固定の「期限付きの許可」、`expires_at` は申請の期限です。どちらの通知も `count` は家の道具と期限付きの許可を合わせた承認待ちの件数です。対象、理由、許可の種類、申請 ID は帯にも通知のデータにも入れません。1 つ前の版のアプリでも通知を押すと窓口が開きますが、期限付きの許可は一覧に並びません。

### アイコンのバッジ

`aps.badge` は送信時の `HouseUnread.badge` です。これは増分ではなく、家で数えた絶対値です。発言通知を前面表示のため抑えたときと、既読の更新で値が変わったときは、`HouseApnsBadgePayload` (`{aps: {badge: number}}`) で現在の値を有効な端末へ送ります。バッジだけの更新には `apns-push-type: alert` と `apns-priority: 5` を指定します。本文も音もなく、Notification Service Extension も通りません。`0` はバッジを消します。起動や既読の移行だけでは APNs へ送りません。アプリは起動・再接続時に間取りの `unread.badge` で値を合わせます。APNs は順序や配信を保証しないため、アプリを開いている間は家の API と SSE の値を使います。

家は送信設定、端末の資格、登録、公開鍵を確認できる場合にだけ APNs へ送ります。暗号化に失敗しても発言の内容を平文では送りません。送信に失敗しても発言や既読は取り消しません。家が APNs に渡した通知は、後から端末を失効させても取り消せません。
