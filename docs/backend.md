# backend の仕様

backend の設定、オーナーのログインのセッション、`/memory` のコミット、夜の切り替えでの backend の役目を決める。
ADR が「backend の仕様書」「backend の設定」に委ねた点はここに書く。
口の形は [events.md](events.md)（取り込み口）・[sandbox-api.md](sandbox-api.md)（sandbox 向けの口）・[ui-api.md](ui-api.md)（UI 向けの API）・[a2a.md](a2a.md)（A2A の受け口）にある。

## 動かし方

- `backend serve` で動く。image は引数なしでこれを動かす。`backend version` は版を出す。
- image にはコンソール `penelope-console` も入る（[console.md](console.md)）。オーナーが `kubectl exec` で動かす。
- 設定は環境変数で渡す。鍵の値は環境変数に置かず、値を書いたファイルの場所を渡す（`_FILE` で終わる変数）。
- 設定に使えない値があれば、起動せずに終わる（終了コード 2）。
- SIGTERM で、待ち受けを閉じ、つながっている long-poll と流れ（コンソールの流れを含む）を切ってから終わる。

## 設定

配置の時間帯は `sandbox/env` の `TZ` に書く。Kubernetes の base は同じ値を backend と receivers にも渡す。backend だけ別の時間帯にする場合に `PENELOPE_TIME_ZONE` を設定する（[ADR-0112](adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)）。

| 変数 | 既定 | 中身 |
| --- | --- | --- |
| `PENELOPE_DATABASE` | `/var/lib/penelope/backend.sqlite` | SQLite のファイル（永続） |
| `PENELOPE_ASSETS_DIR` | `PENELOPE_DATABASE` と同じディレクトリの `assets`（既定では `/var/lib/penelope/assets`） | エージェントが作ったものの写しの置き場（永続、下の「作ったものの写し」） |
| `PENELOPE_SOURCES_DIR` | `/sources` | `/sources` の場所。sandbox から見える場所と同じにする |
| `PENELOPE_MEMORY_DIR` | `/memory` | `/memory` の作業ツリー |
| `PENELOPE_INTAKE_SOCKET` | `/run/penelope/intake/backend.sock` | 取り込み口の Unix socket |
| `PENELOPE_SANDBOX_SOCKET` | `/run/penelope/sandbox/backend.sock` | sandbox 向けの口の Unix socket |
| `PENELOPE_CONSOLE_SOCKET` | なし | コンソールの口の Unix socket の絶対パス（下の「コンソール」）。無ければコンソールは無い。見本は `/run/penelope/console/backend.sock` |
| `PENELOPE_ACCESS_AGENT` | なし | [期限付きの許可](access.md#有効にする)の申請に載せる住人の名前。あれば申請を受ける。`PENELOPE_CONSOLE_SOCKET` も要る |
| `PENELOPE_LISTEN` | `0.0.0.0:8080` | UI 向けの API の TCP の待ち受け（`host:port`、IPv6 は `[::]:8080`） |
| `PENELOPE_METRICS_LISTEN` | なし | metrics 専用の TCP の待ち受け（`host:port`）。設定しなければ開かない |
| `PENELOPE_PUBLIC_URL` | なし | オーナーが backend に届く URL（例: `https://penelope.example.com`）。OAuth の callback はこの下の `/auth/github/callback` |
| `PENELOPE_SANDBOX_TOKEN_FILE` | なし | sandbox 向けの口の本物の token。無ければ、sandbox 向けの口はすべて `401` |
| `PENELOPE_GITHUB_CLIENT_ID` | なし | OAuth App の client ID |
| `PENELOPE_GITHUB_CLIENT_SECRET_FILE` | なし | OAuth App の client secret |
| `PENELOPE_OWNER_GITHUB_ID` | なし | オーナーの GitHub の数値の user ID |
| `PENELOPE_CONVERSATION_URL` | なし | 個人のページから開く、オーナーとエージェントが話す画面の HTTPS URL（例: `https://house.example.com/#/dm/ivy`）。認証情報を含まない HTTPS URL でなければリンクを出さない。backend は中を読まず、行き先が家であることを知らない |
| `PENELOPE_TIME_ZONE` | `TZ`、それも無ければ `UTC` | backend が `/sources` と棚卸しの日付、cron の式に使う時間帯の上書き |
| `PENELOPE_SLEEPINESS_LIMIT` | `90` | 安全網の眠気の上限。0〜99 の整数。この値を超えると backend が眠りを求める |
| `PENELOPE_SLEEP_DEFAULT_MINUTES` | `480` | 安全網で眠る時間。最長時間以下 |
| `PENELOPE_SLEEP_MAX_MINUTES` | `720` | 最初の求めから起きる時刻までの最長時間 |
| `PENELOPE_SLEEP_REPORT_TIMEOUT_MINUTES` | `60` | 眠りを求めてから、切り替えの知らせが来なければ失敗とするまでの分 |
| `PENELOPE_BATCH_QUIET_MINUTES` | `5` | `batch` の最後の受信から待つ時間の基準（QUIET、分） |
| `PENELOPE_BATCH_QUIET_JITTER_MINUTES` | `0` | QUIET の前後に取る幅（分、[一括配送の待ち時間](#一括配送の待ち時間)） |
| `PENELOPE_BATCH_MAX_MINUTES` | `30` | `batch` の最初の受信から待つ上限の基準（MAX、分） |
| `PENELOPE_BATCH_MAX_JITTER_MINUTES` | `0` | MAX の前後に取る幅（分、[一括配送の待ち時間](#一括配送の待ち時間)） |
| `PENELOPE_REDELIVER_MINUTES` | `5` | 渡して ack の無い出来事をもう一度渡すまでの分 |
| `PENELOPE_HEARTBEAT_MINUTES` | なし | heartbeat の待ち時間の基準 N（正の整数、分）。秒指定も無ければ heartbeat は無い（下の「heartbeat」） |
| `PENELOPE_HEARTBEAT_JITTER_MINUTES` | `0` | heartbeat の待ち時間に前後最大 J 分の揺らぎを加える。0 以上 N 未満の整数。`PENELOPE_HEARTBEAT_MINUTES` と一緒にだけ指定できる |
| `PENELOPE_HEARTBEAT_SECONDS` | なし | テスト用。heartbeat の待ち時間を秒で固定する。分単位の設定とは併用できない |
| `PENELOPE_DELIVERY_CRON`・`_A2A`・`_SELF`・`_JOB` | `now` | backend の中の受信元の `delivery` の既定 |
| `PENELOPE_INLINE_SOURCES` | `job` | inline の受信元（`,` で区切る）。`control`・`console`・`access` は書かなくても常に inline。書くと既定を置き換えるので、裏の仕事の終わりを inline のままにするなら `job` も書く。Slack のプラグインの出来事を描いて載せる配置は、その `source` も書く（[events.md](events.md) の「Slack の出来事」） |
| `PENELOPE_GIT_AUTHOR_NAME` | `penelope-backend` | `/memory` のコミットの作者の名前 |
| `PENELOPE_GIT_AUTHOR_EMAIL` | `backend@penelope.invalid` | 同じくメールアドレス |
| `PENELOPE_MEMORY_OWNER_NAME`・`PENELOPE_MEMORY_OWNER_EMAIL` | なし | 画面から保存する記憶の Git 作者の名前とメール。メールが無ければ保存を無効にし、名前が無ければ保存時に `Owner` を使う。履歴では設定した値との完全一致でオーナーを識別する。ログインの認証とは無関係 |
| `PENELOPE_PROMPT_LAYER_TARGET_BYTES` | 16384 | 記憶の画面で毎回読む層の合計に示す目安。runner の同名設定を上書きする配置は backend にも同じ値を渡す |
| `PENELOPE_PROMPT_FILE_MAX_BYTES` | 65536 | 画面からの保存で適用する毎回読む層の 1 ファイルの上限。runner の同名設定を上書きする配置は backend にも同じ値を渡す |
| `PENELOPE_AVATAR` | なし | 選んだアバターの名前。`/memory/avatar/` が無いとき、この名前のアバターを写す（下の「アバター」）。image に入っているのは `penelope`・`natsumi`・`myao`・`aki`・[`sayaka`](../assets/avatars/sayaka/README.md) |
| `PENELOPE_AVATARS_DIR` | なし | 配置のアバターの置き場所。写すアバターを、image の `/app/avatars`（リポジトリの `assets/avatars/`）より先にここで探す |
| `PENELOPE_AGENT_NAME` | アバターの名前、それも無ければ `Agent` | UI に出すエージェントの名前。`/memory/avatar/avatar.json` の名前より優先する |
| `PENELOPE_WEB_DIR` | `/app/web` | Web UI の build の場所。image ではここに入っている |
| `PENELOPE_A2A_SENDERS` | なし | A2A の送り手の allow-list。ServiceAccount を `<名前空間>/<名前>` で `,` で区切る。無ければ A2A の受け口は閉じる |
| `PENELOPE_WARDROBE_GIFT_SENDERS` | なし | たんすに服を足してよい送り手の一覧（[wardrobe.md の「ほかの配置から服を足す口」](wardrobe.md#ほかの配置から服を足す口)）。載った送り手は、足す前にたんすの服の一覧も読める。形は `PENELOPE_A2A_SENDERS` と同じで、それとは別に持つ。無ければ服を足す口は閉じる |
| `PENELOPE_A2A_AUTH` | なし | 送り手の確かめ方。`gated-assertion`・`tokenreview` のどちらか、または両方を `,` で区切る |
| `PENELOPE_A2A_DESCRIPTION` | 空 | Agent Card の説明 |
| `PENELOPE_A2A_DEADLINE_HOURS` | `24` | 開いている Task が、送り手の最後のメッセージから `failed` になるまでの時間 |
| `PENELOPE_A2A_MAX_OPEN_TASKS` | `3` | 送り手ごとの開いている Task の上限 |
| `PENELOPE_A2A_GATED_ISSUER` | なし | `gated-assertion`: gated の発行元（`iss`） |
| `PENELOPE_A2A_GATED_JWKS_URL` | なし | `gated-assertion`: gated の鍵の JWKS の URL |
| `PENELOPE_A2A_AUDIENCES` | なし | `tokenreview`: 送り手の token に求める audience（`,` で区切る） |
| `PENELOPE_KUBERNETES_URL` | `https://<KUBERNETES_SERVICE_HOST>:<KUBERNETES_SERVICE_PORT>` | `tokenreview`: API server の URL |
| `PENELOPE_KUBERNETES_TOKEN_FILE` | `/var/run/secrets/kubernetes.io/serviceaccount/token` | `tokenreview`: backend 自身の ServiceAccount の token。尋ねるたびに読み直す |
| `PENELOPE_KUBERNETES_CA_FILE` | `/var/run/secrets/kubernetes.io/serviceaccount/ca.crt` | `tokenreview`: API server の証明書を確かめる CA |

- GitHub のログインは、`PENELOPE_GITHUB_CLIENT_ID`・`PENELOPE_GITHUB_CLIENT_SECRET_FILE`・`PENELOPE_OWNER_GITHUB_ID` の 3 つと `PENELOPE_PUBLIC_URL` が揃ったときだけ動く。3 つのどれも無ければ、ログインは無く、誰も入れない（[ADR-0010](adr/0010-github-oauth-for-people-tokenreview-for-a2a.md)）。一部だけあるときは、設定の誤りとして起動しない。
- 分単位の設定には正の整数を指定する。揺らぎの幅（`*_JITTER_MINUTES`）に限り 0 も指定できる。
- A2A の受け口は、`PENELOPE_A2A_SENDERS` があるときだけ開く（[ADR-0018](adr/0018-a2a-tasks-in-the-backend-and-replaceable-sender-checks.md)）。そのときは `PENELOPE_PUBLIC_URL`（Agent Card の URL と、`gated-assertion` の `aud` に使う）と `PENELOPE_A2A_AUTH` が要り、選んだ確かめ方に要るものがすべて要る。`gated-assertion` には発行元と JWKS の URL、`tokenreview` には audience と API server と、読める token のファイルと CA のファイル。欠けていれば起動しない。
- `tokenreview` に audience を必ず求めるのは、API server 自身の audience では、その ServiceAccount で動くどの Pod にも mount されている token が通ってしまうためである。
- 服を足す口は、`PENELOPE_WARDROBE_GIFT_SENDERS` があるときだけ開く（[ADR-0121](adr/0121-let-the-owner-and-allowed-agents-add-outfits.md)）。同じ口でたんすの服の一覧を読ませるのも、この一覧に載った送り手だけである（[ADR-0123](adr/0123-let-allowed-senders-read-the-wardrobe-before-giving.md)）。送り手の確かめ方は A2A と共有するので、そのときも `PENELOPE_A2A_AUTH` と、選んだ確かめ方に要るものがすべて要る。`gated-assertion` を選んだときは、`aud` に使う `PENELOPE_PUBLIC_URL` も要る。欠けていれば起動しない。一覧の中に同じ名前は 2 つ置けない（名前が服の `from` と出来事の `stream` になるため）。
- `PENELOPE_A2A_SENDERS` も `PENELOPE_WARDROBE_GIFT_SENDERS` も無ければ、ほかの `PENELOPE_A2A_*` は読まない。`PENELOPE_A2A_DESCRIPTION`・`PENELOPE_A2A_DEADLINE_HOURS`・`PENELOPE_A2A_MAX_OPEN_TASKS` は A2A の受け口だけが使う。
- `PENELOPE_AVATAR` が名前の形（小文字・数字・`.`・`_`・`-`）でなければ起動しない。

### 一括配送の待ち時間

`batch` の期限は `min(最後の受信時刻 + QUIET, 最初の受信時刻 + MAX)`（[ADR-0157](adr/0157-choose-both-batch-waits-once-per-batch.md)）。`now` と一緒に渡す場合と起床時は[出来事の仕様「いつ渡すか」](events.md#いつ渡すか)に従う。

- QUIET と MAX のそれぞれで、基準を N 分、幅を J 分とする。J は 0 以上 N 未満の整数に限る。基準を省いたときはその既定値と比べる。範囲外や整数でない値なら起動しない。
- J を省くか 0 にした側は N 分で固定する。J が正なら `60 × (N − J)` 秒から `60 × (N + J)` 秒までの整数秒を、両端を含めて同じ確率で選ぶ。例えば QUIET が 4 分で幅が 3 分なら 60〜420 秒、MAX が 15 分で幅が 5 分なら 600〜1200 秒になる。
- 待ちの対象は `events` のうち `delivery = 'batch'` で `due_ms` と `acked_ms` がともに `NULL` の行である。その最小の `seq` をバッチの識別に使う。配置ごとの乱数の種、この `seq`、QUIET か MAX かの区別から、それぞれの抽選結果を再現する。`nextWakeAt` で long-poll を起こす時刻を求めるときも、`releaseBatch` で解放を判断するときも、同じバッチの期限を使う。
- 少なくとも一方の幅が正なら、backend は起動時に SQLite の隣の `<PENELOPE_DATABASE>.batch-seed` から種を読む。ファイルが無いときだけ新しい種を作り、保存してから使う。保存できない場合や既存の種が読めない場合は起動しない。両方の幅が 0 ならファイルを読み書きしない。抽選結果は保存せず、SQLite のスキーマも変えない。
- 設定を変えて起動したときは、既に待っている分にも新しい基準と幅を適用する。導入前の分も含め、起動時刻ではなく保存済みの `received_ms` の最小値と最大値から数える。解放済みの行は再び待たせない。

種は 32 バイトのバイナリファイルで、配置ごとに別のものを使う。初回は同じディレクトリの一時ファイルに書き終えてから、ハードリンクで確定する。他の起動処理が先に確定した場合は、そちらを読む。書き込みとハードリンクが可能な永続領域に置く。

- バックアップには SQLite と一緒に `<PENELOPE_DATABASE>.batch-seed` を含め、同じ配置に戻す。SQLite だけのバックアップには種が含まれない。別の配置を作るときは種を複製しない。
- 起動できないときは、ファイルの種類と長さ、権限、空き容量を確認する。種が壊れていたら backend を止めたまま、その配置のバックアップから戻す。戻せない場合は壊れたファイルを退避して起動する。種がないと新しく作るため、待っているバッチの期限が変わり得る。

## metrics

[ADR-0072](adr/0072-number-only-metrics-and-backups-after-sleep.md) に従い、`PENELOPE_METRICS_LISTEN` の `GET /metrics` にだけ Prometheus text 形式（0.0.4）で応答する。認証はしない。UI 向けの待ち受けにはこのパスを置かず、metrics の待ち受けを Ingress に載せない。

Pod のこのポートに届く者と住人自身の sandbox（loopback）から読める。収集先の Prometheus を読める者も同じ値とラベルを読める。気分の文、会話、記憶、出来事の中身、鍵、アカウント ID は出さない。住人の名前は配置が Prometheus の target に付け、backend は付けない。

次の系列はすべて gauge である。

| 名前 | 値 |
| --- | --- |
| `penelope_sleep_last_completed_timestamp_seconds` | 最後に眠りの 4 段が済んだ Unix 時刻（秒、小数あり）。新しいセッションが始まれば、途中の段が失敗しても数える。永続の眠りの記録から引く。まだ完了がなければ `0` |
| `penelope_sleepiness` | 眠気（0〜100） |
| `penelope_awake_seconds` | 直近に起きてからの秒数。眠りの間は眠りを求めた時点の値 |
| `penelope_context_tokens`、`penelope_context_window_tokens` | 最後に報告された本体のコンテキストのトークン数と上限。値がなければ両方を省く |
| `penelope_sleep_state{state="…"}` | `awake`、`falling_asleep`、`asleep`。現在の状態だけ `1`、残りは `0` |
| `penelope_sleep_wake_timestamp_seconds` | 予定の起床 Unix 時刻（秒、小数あり）。起きているときは `0` |
| `penelope_sleep_requests_7d{requested_by="…"}` | 直近 7 日間に受けた新しい眠りの求めの数。本体の `agent`、安全網の `safety_net`、オーナーの `owner`を分け、0 件でも各系列を出す。完了前の求めも数えるが、起きる時刻の置き直し、再送、拒否は数えない |

### 使用量と Claude の枠

[ADR-0150](adr/0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) の系列。

| 名前 | 型 | ラベル | 値 |
| --- | --- | --- | --- |
| `penelope_usage_tokens_total` | counter | `model`, `purpose`, `kind` | [計測開始](#累計の開始と加算)からのトークン数。単価なしも含む |
| `penelope_usage_usd_total` | counter | `model`, `purpose`, `kind` | 同じ期間の API 単価による換算額（米ドル）。請求額ではない |
| `penelope_claude_usage_ratio` | gauge | `window` | 最後に観測した枠の使用率（0〜1） |
| `penelope_claude_reset_timestamp_seconds` | gauge | `window` | その枠のリセットの Unix 時刻（秒） |

- `model` は[使用量の報告](sandbox-api.md#報告する値)の `provider/model` を表示名に替えずに使う。モデル不明は `unknown`。配置はモデル ID に鍵やアカウント ID などの非公開の値を使わない。`purpose` は `turn`・`sub_agent`・`night`・`compaction`、`kind` は `input`・`output`・`cache_read`・`cache_write`。日付、報告 ID、セッション名、サブエージェント名は付けない。
- `model` は形式と長さを検査しても異なる ID の数を制限できない。1 配置で累計に初めて入った順に 128 ID までを区別し、それ以降の新しい ID は `other` にまとめる。`unknown` と `other` は別枠とする。既存の ID を入れ替えない。これで 1 counter あたり最大 `(128 + 2) × 4 × 4` 系列となる。日計にはこの上限を適用しない。
- ラベル値は二重引用符で囲み、`\`・`"`・改行をそれぞれ `\\`・`\"`・`\n` として書く。値をラベル名や系列名には使わない。
- 報告のあるモデルと使いみちの組だけ、4 種を出す。単価ありの報告が 1 件でもあれば、その分だけを足した額を 0 の種類も含めて出す。単価なししかなければ額の系列を出さない。日計や単価の更新では累計を計算し直さない。
- `window` は `5h` と `7d`。[枠の報告](sandbox-api.md#claude-の枠)を枠ごとに 1 件だけメモリに持つ。取得のたびに現在時刻と比べ、リセット時刻以降は使用率と時刻の両方を省く。報告がない枠も出さない。再起動後は次の報告を待つ。片方の枠からもう片方を推定しない。
- 枠はアカウント単位である。同じアカウントを使う住人の系列は、同じ枠を別の時点で見た値なので足さない。そのアカウントの target に絞り、枠ごとに使用率の最大値を読む。例えば全 target が同じアカウントなら `max by (window) (penelope_claude_usage_ratio)` とする。

## アバター

エージェントのアバターは記憶の `/memory/avatar/` にあり、エージェントが育てる（[ADR-0036](adr/0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md)）。

- 起動のとき、`/memory/avatar/` という名前のものが無く、`PENELOPE_AVATAR` があれば、`PENELOPE_AVATARS_DIR` と `/app/avatars` の順に `<名前>/avatar.json` を持つディレクトリを探し、`/memory/avatar/` に写す。どちらにも無ければ起動しない。在れば中身を見ずに触らない。
- 写すときは、リンクをたどった先のファイルを写し、`..` で始まる名前（Kubernetes の volume の `..data` など）は写さない。写したディレクトリとファイルのグループを `/memory` のグループ（Pod の共有のグループ）にし、ディレクトリは `rwxrwsr-x`（set-group-ID を付ける）、ファイルは `rw-rw-r--` にして、sandbox のエージェントが書き換えられるようにする。グループは設定を持たず、`/memory` のものを使う。写し元の持ち主と権限、`/memory` の set-group-ID が引き継がれるかには頼らない。写したら、`avatar/` だけを `Avatar <名前>`（本文 `Copied from <写し元>`）でコミットする。コミットに失敗しても起動し、次のターンの終わりのコミットに入る。
- 写せないとき（`/memory` に書けないなど）は、ログに残して起動し、写し元のアバターを出す。次の起動でまた写そうとする。
- `avatar.json` は JSON の object で、次の項目を読む。ほかの項目は読まずに残す。
  - `name`: 名前の既定（空でない文字列）。`PENELOPE_AGENT_NAME` が無いときに使う。名前は起動のときに決め、動いている間は変えない。
  - `icons`: 表情ごとのアイコンの画像の場所（`/memory/avatar/` からの相対の場所）。Web UI・ホーム画面のアイコンに使う（[ui-api.md](ui-api.md) の「エージェント」）。
  - `pngIcons`: 表情ごとの PNG の場所。Slack の投稿のアイコンに使う。
- 表情の画像は、拡張子が `.png`・`.jpg`・`.jpeg`・`.gif`・`.webp`・`.svg` のどれか（`pngIcons` は `.png`）で、中身がその種類であり、4 MiB 以下で、リンクをたどった先が `/memory/avatar/` の中の普通のファイルであるもの。`/memory/avatar/` そのものがリンクなら、何も読まない。規則に合わない表情は出さず、ログに残す。`avatar.json` が読めないときはアイコンの無いエージェントとして出す。どちらでも起動は止めない。
- 規則のコードは `packages/avatar` にあり、sandbox の `avatar check` も同じコードで読む（[pod.md](pod.md) の「アバター」）。
- `avatar.json` と表情は、起動のときと、`/memory` のコミットが何かをコミットしたあと（ターンの終わり）に読み直す。画像の中身は、配るたびに読む。
- 姿（`appearance.yaml`）と描画の既定（`sdctl-params.yaml`）も `/memory/avatar/` に置く。backend は、描画の版と試し描きの描画入力を確定・照合するときに、確定済みの版からこの 2 つを読む。たんすとポーズの案は記憶に置かず、backend が持つ（下の「たんすとポーズの案の置き場」）。

### 記憶からたんすを移す

[ADR-0120](adr/0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) の Decision 項 5 の移し方をここで決める。ファイルの形は [wardrobe.md の「記憶のファイルからの取り込み」](wardrobe.md#記憶のファイルからの取り込み) にある。対象のパスは `avatar/wardrobe.yaml`・`avatar/poses.yaml`・`avatar/wardrobe/` の下・`avatar/poses/` の下である。

1 回の試しは、`/memory` のコミットと同じ待ち行列の中で、次の手順を上から順に、今の状態を見ながら進められるところまで進める。手順 3 で取り込めたら、同じ試しの中で手順 4 に進む。見送った手順があれば、その試しはそこで終わる。どの手順も、途中で落ちれば次の試しで同じ手順からやり直せる。

1. SQLite に `wardrobe` の行があり、`memory_cleared_at` が入っていれば、何もしない（移し終えている）。
2. 記憶の HEAD に `avatar/appearance.yaml` が普通のファイルとして無ければ、何もしない。
3. `wardrobe` の行が無ければ、取り込む。
   - HEAD に `avatar/wardrobe.yaml` か `avatar/poses.yaml` があれば、HEAD から取り込む。その前に、対象のパスに未確定差（作業ツリーと index。無視されない未追跡ファイルも含む）が無いことを確かめ、あれば見送る。`wardrobe.yaml` か `poses.yaml` が読めない形なら、見送ってログに 1 行残す。取り込んだ行の `moved_from` は HEAD、`memory_cleared_at` は空のままにする。
   - どちらも無く、HEAD の第一親の履歴に移し方のコミット（下の題と本文）があれば、そのコミットの親から取り込む（SQLite だけが移す前に戻ったとき）。`moved_from` はその親、`memory_cleared_at` は空のままにして手順 4 へ進む。
   - どちらでもなければ、服の無いたんすを作る。`moved_from` と `memory_cleared_at` は空のままにする。見本だけが残っている場合も手順 4 で消す。
   - 取り込む元に `poses.yaml` が無ければ（`wardrobe.yaml` の有無にかかわらず）、基本のポーズの案を、`PENELOPE_AVATARS_DIR`、`/app/avatars` の順に探した最初の `poses.yaml` から取り込む。どちらにも無ければポーズの案は空である。
   - 記憶から取り込む名前とタグは、新たに禁じた文字だけを 1 文字ずつ空白 1 つに置き換えてから検査する。旧い規則でも禁じていた文字は補正しない。補正しても形に合わない項目、上限を超える項目、合わない見本は取り込まない。補正して取り込んだものと取り込まなかったものは、有効な ID だけをログに残す。中身はログに出さない。
   - 見本は先に `PENELOPE_ASSETS_DIR` の下に置き（下の「たんすとポーズの案の置き場」）、項目と `wardrobe` の行を 1 つの SQLite の transaction で入れる。`wearing` が取り込まなかった服を指していれば、`wardrobe.wearing` は `NULL` にする。
   - transaction が済んだら、確定済みのスナップショットを作り直し、描き手の `rev` を 1 増やす。コミットを伴わない取り込み（服の無いたんすを作ったとき、取り込んだ後で手順 4 が見送られたときを含む）でも同じである。
4. `wardrobe` の行があり、`memory_cleared_at` が空なら、記憶から消す。
   - HEAD に対象のパスのファイルがあれば、対象のパスに未確定差が無いことを確かめ（あれば見送る）、HEAD にある対象のファイルを全部消すコミットを、オーナーの保存と同じく HEAD を起点にした一時 index で組む。題は `Avatar: wardrobe`、本文は `Moved the wardrobe and the poses out of memory`、作者は `PENELOPE_GIT_AUTHOR_*` である。HEAD を進めてから、作業ツリーの対象のファイルのうち親の版と同じものを消し、対象のパスの index を HEAD にそろえ、`memory_cleared_at` を入れる。親の版と違うもの（その間の手編集）は消さない。
   - HEAD に対象のパスのファイルが無く、HEAD の第一親の履歴の `moved_from` より後に移し方のコミットがあれば（消すコミットの途中で落ちたとき）、作業ツリーと index に残った対象のファイルのうち、そのコミットの親の版と同じものを消し、対象のパスの index を HEAD にそろえてから、`memory_cleared_at` を入れる。
   - HEAD に対象のパスのファイルが無く、移し方のコミットも無ければ（取り込んだ後でファイルが手で消されたとき）、作業ツリーにも index にも触れず、`memory_cleared_at` を入れる。

- 試すのは、起動のとき（最初のアバターの写しの後で、ターンの終わりのコミットより先）、移し終えるまでの間に `/memory` のコミットが何かをコミットしたとき、移し終えるまでの間にたんすの操作・贈り物・一覧の読み（`GET /v1/wardrobe` など）を受けたときである。最後のものは、手編集を消すなどしてコミット無しで作業ツリーがきれいに戻ったときのためで、操作を断る前に 1 回試す。
- 移し方のコミットを履歴から探すときは、題と本文の両方で見分ける（ADR-0092 の移し方のコミットも同じ題を持つため）。
- 取り込みが済むまで、status、描き手、取り込み口は、たんすが無いスナップショットを出し、たんすの操作は下の「たんすとポーズの案の置き場」のとおり断る。送り手の贈り物と一覧の読みは、中の理由を返さずに `503` で断る（[wardrobe.md の「ほかの配置から服を足す口」](wardrobe.md#ほかの配置から服を足す口)）。取り込んだ後は、記憶から消し終えていなくても、操作と贈り物は通る。
- `memory_cleared_at` が入った後に記憶に置かれた `wardrobe.yaml` などは、読まず、消さない。手順 4 の前に記憶のファイルに入った変更は取り込まない（記憶の履歴には残る）。
- 旧版が残した書きかけの記録（`.git/path-edit.json`）は読まない。旧版が落ちて作業ツリーに書きかけが残っていれば、それは手編集と同じく次のターンの終わりに確定し、移し方はその後で試す。
- 移し方は着替えを記録しない。

### たんすとポーズの案の置き場

[ADR-0120](adr/0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) の置き場と、1 件ずつの操作の確定のしかたをここで決める。口は [sandbox 向けの口](sandbox-api.md#たんすとポーズの案)（エージェントの CLI と描き手）、[UI 向けの API](ui-api.md#服)（オーナー）、[ほかの配置から服を足す口](wardrobe.md#ほかの配置から服を足す口)（送り手）にある。

- SQLite の表は次のとおりである（schema 23）。

| 表 | 欄 |
| --- | --- |
| `wardrobe` | 1 行だけ。`wearing`（服の ID か `NULL`）、`created_at`、`moved_from`（記憶から取り込んだコミットか `NULL`）、`memory_cleared_at`（記憶から消し終えた時刻か `NULL`）、`last_change_seq`（発行した着替えの `seq` の最大。初めは 0）、`pruned_change_seq`（消した着替えの `seq` の最大。初めは 0）。この行があることが「たんすがある」ことである |
| `wardrobe_outfits` | `id`（主キー）、`position`、`name`、`prompt`、`added_by`（`self`・`owner`・`gift`）、`sender`（`gift` のときだけ。送り手の名前）、`sample`（見本の SHA-256 か `NULL`）、`added_at` |
| `wardrobe_poses` | `id`（主キー）、`position`、`name`、`prompt`、`moods`（JSON の配列か `NULL`）、`faceless`、`full_only`、`named`、`shape`、`added_by`（`self`・`owner`）、`sample`、`added_at` |
| `outfit_changes` | `seq`（主キー。`last_change_seq` に 1 を足した値）、`id`（UUID）、`occurred_at`、`outfit_id`、`outfit_name` |

- 見本は `PENELOPE_ASSETS_DIR` の下の `wardrobe/<SHA-256>.webp` に、中身の SHA-256 の名前で置く。`.part` に書いてから名前を変える。同じ中身は 1 つのファイルを共有する。どの行からも指されなくなった見本は、その操作の確定の後で消す。起動のとき、どの行からも指されないファイルと残った `.part` を消す。見本は SQLite と同じ永続の場所にあり、配置の backup は両方を一緒に写す。
- 操作は「服を足す」「服を直す」「服を消す」「着替える」「ポーズを足す」「ポーズを直す」「ポーズを消す」「見本を置く」である。1 つの操作は 1 つの SQLite の transaction で、1 つの項目と、要るなら `wardrobe` の行と `outfit_changes` の 1 行を変える。書く見本があれば transaction の前にファイルを置き、transaction が失敗したらそのファイルが指されていなければ消す。
- 決まった姿が無ければ（記憶の HEAD に `avatar/appearance.yaml` が無い）、操作は `409`（`no-figure`）で断る。姿はあるが、たんすをまだ取り込めていなければ、上の移し方を 1 回試してから、まだ取り込めなければ移せない理由で断る。記憶のたんすのファイルに未確定の手編集があれば `409`（`wardrobe-dirty`）、読めない形なら `409`（`wardrobe-unreadable`）である。取り込んだ後で記憶から消し終えていないだけなら、操作は通る。
- `id` を省いた足す操作には、`outfit-<n>`・`pose-<n>`（使っていない最小の `n`）を付ける。
- 着替えて `wearing` が別の服になったら、同じ transaction で `last_change_seq` を 1 増やし、その値を `seq` にして `outfit_changes` に 1 行足す。服なしへの変化は記録しない。`seq` は行を消しても戻らない。
- `outfit_changes` は 24 時間を過ぎた行を、活動の記録と同じ時に消し、同じ transaction で、消した行の `seq` の最大を `pruned_change_seq` に入れる（今の値より小さくはしない）。
- 直す操作で描画入力が変われば、同じ transaction で `sample` を `NULL` にする（試し描きの見本があればそれにする）。中身が変わらなければ何も書かない。
- オーナーの操作に `PENELOPE_MEMORY_OWNER_EMAIL` は要らない。記憶にコミットしないためである。
- 操作が確定したら、確定済みのスナップショット（下の「いまの服」）を作り直し、描き手の `rev` を 1 増やす（[sandbox-api.md の「描き手」](sandbox-api.md#描き手)）。`/memory` のコミットが `avatar/` を変えたときと、移し方でたんすを取り込んだときも同じである。
- [着替えの変更一覧](events.md#着替えの変更一覧)は `outfit_changes` から返す。カーソルは `s-<seq>` で、今のカーソルは `s-<last_change_seq>` である。`after` の `seq` が `pruned_change_seq` より小さければ、その後の変更が消えているので `409`（`outfit-cursor-lost`）、`last_change_seq` より大きければ（backend の SQLite が戻ったとき）同じく `409` である。それ以外は、`after` より後で `through` までの行を返す。最後の着替えから 24 時間たって行が消えても、`after` が `last_change_seq` と同じなら、変化なし（`changes: []`）として答えられる。
- この版より前のたんすの操作のコミット（題 `Wardrobe: <操作>` と `Owner: <操作>`）は記憶の履歴に残り、記憶の閲覧では引き続き下の「コミット済みの記憶の閲覧」の書き手で出す。

### 試し描き

- オーナーが頼んだ試し描きは、backend がメモリに持ち、描き手が取りにくる。永続にしない。backend の再起動で消える。
- 同時に持つ試し描きは、ポーズの案と服の案を合わせて 1 件である。新しい頼みは、前の頼みとその絵を取り消す。
- 依頼の時点で、体の線・描画の既定・服のタグ・ポーズ・顔の入力を固定し、`TrialOrder` の `outfit_prompt`・`sketch`・`source` に含める。ポーズの案ではいまの服のタグ、服の案では案のタグを使う。顔は [UI API の規則](ui-api.md#試し描き)で選ぶ。描き手は今の気分から選び直さない。届いた結果が依頼の入力と違うか、体の線・描画の既定が変わったか、ポーズの案でいまの服かそのタグが変わった場合は結果を採らない。別の服で描き直さない。
- 描けた画像（透過の WebP と、見本にする WebP）は `PENELOPE_ASSETS_DIR` の下の `trials/` に置く。描けてから 30 分たったとき、次の試し描きが来たとき、その試し描きを見本にして足すか直したとき、起動のときに消す。
- 試し描きの依頼と結果の照合、見本の `digest` の照合は、いまの服が無くても、体の線と描画の既定（`figure`）と依頼の中身だけで行う。いまの服を要るのは、ポーズの案の試し描きだけである。
- 姿はあるが体の線か描画の既定を読めず、描画入力を確定できないときは `409`（`figure-unreadable`）で断る。
- 最後に描き手が `GET /v1/drawer/work` を呼んでから 2 分たっていれば、描き手がいないものとして、新しい頼みを `503`（`drawer-unavailable`）で断る。

## 状態

- 状態は `PENELOPE_DATABASE` の SQLite の 1 つのファイルに置く（[ADR-0002](adr/0002-one-intake-and-a-runner-that-pulls-events.md)）。待ち行列、途中経過と活動の記録、使用量の日計、予約、セッションの切り替えの記録、ログインのセッション、A2A の Task、サブエージェントごとに runner が最後に知らせたもの（目的と閉じたか）などを持つ。
- エージェントごとの今の状態（`thinking` か `waiting`）とその状態になった時刻は別に残さず、途中経過の記録の最後の `turn_start` か `turn_end` から引く（[sandbox-api.md](sandbox-api.md) の「途中経過」）。途中経過が 30 日で消えて（「活動の記録」）どちらも無くなったエージェントは、まだターンの無いエージェントと同じく `waiting` である。
- schema は migration の列（`packages/backend/src/db.ts` の `MIGRATIONS`）で進める。版は `PRAGMA user_version` で、その数の migration が当たっている。migration は足すだけで、書き換えない。backend より新しい版のファイルは開かずに止まる。モデル候補は runner から受け取り、SQLite には保存しない。
- migration は一方通行である。たとえば schema 21 に上げた DB は版 20 までの backend では開けない。backend を旧版に戻すときは、DB も移行前のバックアップに戻す。

| 版 | 足したもの |
| --- | --- |
| 1 | 出来事の列、会話の履歴（`history`）、途中経過、予約、セッションの切り替え、ログインのセッション |
| 2 | A2A の Task |
| 3 | サブエージェント（`sub_agents`）と、途中経過の記録から最後の `turn_start`・`turn_end` を引く索引 |
| 4 | 知らせの購読（`push_subscriptions`） |
| 5 | 作ったものの写し（`assets`） |
| 6 | オーナーの画像の写し（`assets` を作り直して `agent` を空でもよくし、`reply_id` を `message_id` にした。履歴の `files`） |
| 7 | 活動の記録（下の「活動の記録」） |
| 8 | オーナーが保存したモデルと思考の深さ（`model_settings`、配置ごとに 1 組） |
| 9 | 夜の照合係（`turns` の作り直し） |
| 10 | 夜の段ごとの記憶の変更量（下の「活動の記録」） |
| 11 | A2A の添付の有無と Task の成果画像の参照 |
| 12 | 夜の最後の記憶の版（`session_rotations.memory_head`）と、読まれた記録（`memory_reads`） |
| 13 | 答える口（`events.answer_via`、[ADR-0060](adr/0060-answer-through-the-event-source.md)） |
| 14 | iPhone の端末（`app_devices`） |
| 15 | 会話の既読（`conversation_read`） |
| 16 | APNs の登録（`apns_registrations`） |
| 17 | 眠気（`sleepiness`） |
| 18 | 眠りの記録（`sleeps`。下の「版を上げるとき」） |
| 19 | 気分（`sleepiness.mood`。下の「気分」） |
| 20 | 気分の顔（`sleepiness.mood_face`。下の「気分」） |
| 21 | 同乗の配送（`events.delivery` に `carry` を認めるため `events` を作り直す、[ADR-0104](adr/0104-carry-events-with-other-turn-input.md)） |
| 22 | 夜の照合係と整理係のモデルと思考の深さ（`night_model_settings`、配置ごとに 1 組、[ADR-0044](adr/0044-check-memory-against-records-before-nightly-organization.md)） |
| 23 | たんすとポーズの案（`wardrobe`・`wardrobe_outfits`・`wardrobe_poses`）と着替えの記録（`outfit_changes`）。上の「たんすとポーズの案の置き場」、[ADR-0120](adr/0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) |
| 24 | 止まっているか（`pause`。1 行で、止めているなら止めた時刻を持つ。下の「停止」） |
| 25 | [期限付きの許可](access.md#保存)の申請と応答（`access_requests`） |
| 26 | `sleeps.requested_by` に `owner` を追加。下の「版を上げるとき」 |
| 27 | 使用量の日計と受領した報告 ID（`usage_daily`・`usage_receipts`。下の「使用量」） |
| 28 | サブエージェントの既定のモデルと思考の深さ（`sub_agent_model_settings`、配置ごとに 1 組、[ADR-0149](adr/0149-choose-a-default-and-override-the-model-for-each-sub-agent.md)） |
| 29 | [累計の開始と加算](#累計の開始と加算)（`usage_start`・`usage_totals`） |

- 版 28 は `MIGRATIONS` の末尾に 1 件足す。`night_model_settings` と同じく `singleton`（主キー、1 のみ）・`model`・`thinking` を持ち、両方の値を必須とする。初めは空で、[設定](ui-api.md#設定)で「日中と同じ」に戻すと行を消す。日中の組は写さない。本体が個々の仕事に指定した値は runner の [サブエージェントの記録](sandbox-api.md#サブエージェントの記録runner) にだけ残す。

- 出来事・旧会話の履歴・A2A の Task は消さない。いつまで残すかは、量が問題になったときに決める。途中経過と活動の記録の 1 行は、下の「活動の記録」の期間で消す。
- `/sources` の保存期間による削除はまだ無い。

旧会話・通知・iPhone 向けの表（`history`・`push_subscriptions`・`app_devices`・`conversation_read`・`apns_registrations`）は schema を進めず残す。会話が家に移ってから（[ADR-0079](adr/0079-open-resident-pages-from-the-house.md)、[ADR-0080](adr/0080-connect-the-iphone-app-to-the-house.md)）、これらの表に新しい行は増えない。新しい会話の本文と画像は [家](house.md) が持つ。backend は過去の返事の数だけをターンの要約に含める。

## 停止

[ADR-0134](adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) の、オーナーが本体を止める状態である。止まっているかの正は backend の SQLite で、再起動しても続く。止めるのと再開するのは、取り込み口の socket の [`PUT /v1/pause`](events.md#receivers-のプラグイン用の口) だけである。sandbox 向けの口と UI 向けの API には、止める口も再開する口も無い。家に住んでいるかは backend の知らない事柄なので、「家を離れているときだけ止められる」は家が確かめる。

- 止める要求は、寝つく間なら `409` で断る。起きているときと寝ているときは受ける。
- 止めると、同じトランザクションで、待ち行列に残る出来事をすべて閉じる。まだ渡していないもの（`now`・`batch`・`carry`）も、渡して ack の無いものも、ack されたものとして扱い、二度と渡さない。そのうえで、待っている `GET /v1/events` をすぐに起こし、`{events: [], paused: true}` を返す。runner は走っている本体とサブエージェントのターンを中断し、受け取ってまだターンに入れていない出来事を捨てる。中断したターンの結果は `stopped` で、失敗に数えない（[sandbox-api.md の「出来事を取る」](sandbox-api.md#出来事を取る)）。sandbox の中のプロセス（裏の仕事、描き手）は止めない。
- 止まっている間は次のとおりにする。
  - 取り込み口の出来事は `202` で受けて捨てる（[events.md の「取り込み口」](events.md#取り込み口)）。
  - sandbox の `POST /v1/self-events` と `POST /v1/job-events` は `202` で受け、出来事は入れずに捨てる。runner は受けられたものとして、送り直す控えを消す。裏の仕事の終わりは活動の記録には残す。
  - heartbeat の出来事を入れない。
  - 予約は、時刻が来た回を出来事にせず捨て、cron なら次の時刻に進め、1 回だけなら消す。
  - 新しい A2A の依頼は、[A2A の受け口](a2a.md#新しい依頼)で `rejected` の Task として返す。聞き返しへの答えは `UnsupportedOperation` で断り、Task は変えない。開いている Task の期限は進む。
  - [ほかの配置が服を贈った](wardrobe.md#ほかの配置から服を足す口)ときは、服を足し、`wardrobe` の出来事は入れない。
  - 眠りを始めない。本体の `POST /v1/sleep` とオーナーの `POST /v1/owner-sleep`は `409` で断り、眠気の安全網も働かない。オーナーの起床（`POST /v1/wake` と UI API の `POST /api/wake`）は `409` で断る。
  - 寝ているときに止めた場合も、眠りの状態は時計どおりに進む。起きる時刻が来たら起きた記録を残し、眠気を戻す。`wake` の出来事は入れずに持ち越す。`sleeps` の行は「起きたがまだ `wake` を入れていない」（`woken_ms` があり `wake_notice_seq` が無い）ままになり、`wake` を入れる確かめは止まっている間は何もしない。この状態は SQLite にあるので、再起動しても失われない。
- 再開したときに入れる出来事は多くても 1 件である。再開と出来事は同じトランザクションで確定する。
  - 起きていて、持ち越した `wake` が無ければ、`resume` の出来事を 1 件入れる（[events.md の「再開したときの出来事」](events.md#再開したときの出来事)）。
  - 持ち越した `wake` があれば（止まっている間に起きた）、その `wake` を 1 件だけ入れ、`resume` は入れない。`wake` はふだんの形で、止められていたことは載せない。
  - まだ寝ていれば何も入れない。起きる時刻にふだんどおり `wake` が入る。
  - 同じ眠りの間に何度止めて再開しても、その眠りの `wake` は 1 件だけである。
- heartbeat は再開したときから数え直す。
- 止まっているかと止めた時刻は、[本体の状態](sandbox-api.md#本体の状態)の `paused` と `paused_at` で読める。個人のページの「今の様子」と、receivers の家のプラグインはここから読む。
- [コンソール](console.md#話しかける)で打った言葉は、`409`（`paused`）で断る。取り込み口と違い、受けたとは答えない。コンソールから起こす操作も `409` で断る。コンソールには、止める口も再開する口も無い。
- [期限付きの許可](access.md#寝ている間と止まっている間)の申請と応答は `409`（`paused`）で断る。
- 活動の記録には停止と再開の行を足さない。止めたことは中断したターンの `stopped` に、再開したことはその後のターンのきっかけの `resume` に表れる。

## コンソール

[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) の、オーナーが backend のコンテナの中から本体に話しかける口である。口の形と画面は [console.md](console.md) にある。

- `PENELOPE_CONSOLE_SOCKET` があるときだけ、その場所に Unix socket を作って待ち受ける。この socket は backend の UID だけが読み書きできる mode（`0600`）で作る。ほかのコンテナと共有する取り込み口と sandbox 向けの口の socket（誰でも書ける mode）とは作り方を分ける。作れなければ起動しない。TCP では待ち受けない。
- 配置が指定するのはこの設定 1 つである。runner は sandbox 向けの口の [`GET /v1/console`](sandbox-api.md#コンソールの有無) で有無を知る。コンソールの socket は sandbox 向けの口より先に開き、有無を答える時点で待ち受けの成否を決めておく。
- 有効から無効に変えるときと、前の版で receivers の受信元に `console` の名前を付けていた配置の手順は、[console.md の「有効にする」](console.md#有効にする)にある。
- socket の置き場所は、backend のコンテナだけが mount する emptyDir である（[pod.md の「volume」](pod.md#volume)）。取り込み口や sandbox 向けの口の socket と同じ volume に置かない。設定でどちらかと同じディレクトリを指定すると、backend は起動しない。
- コンソールで打った言葉は、backend の中の受信元 `console` の出来事にして、ほかの出来事と同じ取り込みの処理で待ち行列と `/sources` に入れる（[events.md の「コンソールの出来事」](events.md#コンソールの出来事)）。`console` は設定を読むときに inline の受信元の集合に入れる。`PENELOPE_INLINE_SOURCES` に書かなくてよい。
- 寝つく間と寝ている間は、出来事を入れて取っておく。起きる前に止めれば、取っておいた出来事もほかと同じく閉じる。[止まっている](#停止)間は、入れずに断る。
- コンソールから起こす操作は、UI 向けの API の `POST /api/wake` と同じ操作である（上の「夜の切り替え」。[ADR-0091](adr/0091-let-the-owner-wake-a-sleeping-agent.md)）。
- コンソールから日中のモデルと思考の深さを読み書きする操作は、[UI 向けの API の設定](ui-api.md#設定)（`GET /api/settings`・`PUT /api/settings`）と同じである。サブエージェントの既定と夜の照合係・整理係の組は扱わない。
- つないでいるコンソールには、活動の記録に残した途中経過、runner から受けた書きかけ、ターンの終わりの口で知ったターンとコンソールの言葉の結び付き、本体の状態、サブエージェントの一覧、受け付けたコンソールの言葉を配る。同時につなげる数に上限は置かない。
- 書きかけは保存しない。本体と閉じていないサブエージェントの進行中のターンの、閉じていないブロックの書きかけだけを、上限の内でメモリに持ち、後からつないだコンソールに渡す。連番の欠けたブロックと上限を超えたブロックは捨ててコンソールに知らせ、終わったターンと閉じたサブエージェントの書きかけも捨てる（[console.md の「書きかけ」](console.md#書きかけ)）。`PENELOPE_CONSOLE_SOCKET` が無ければ、`POST /v1/partials` は受けて捨てる。
- コンソールの口には、認証もオーナーのセッションも無い。socket に届くのは backend のコンテナの中のプロセスだけで、そこで動かせる者は Kubernetes の RBAC（`pods/exec`）で決まる。

同じ socket で、オーナーの CLI `penelope-access` が[期限付きの許可](access.md#penelope-access)の申請を読み、応答を渡す。

receivers のプラグインは、別の socket である[取り込み口](events.md#receivers-のプラグイン用の口)から、[表示用の一覧](access.md#家の窓口での見せ方)だけを読める。寝ている間も停止中も読める。コンソールの socket や応答の権限は渡さない。

## 作ったものの写し

backend は A2A の成果画像（[ADR-0047](adr/0047-exchange-images-over-a2a.md)）を保存する。家の発言に付く画像は [家](house/agents.md#発言の表情と画像) が持つ。

- 写しは `PENELOPE_ASSETS_DIR` の下の 1 つのファイル `<ID>.<拡張子>`（`png`・`jpg`・`gif`・`webp`）で、ID は UUID である。`/sources` とも `/memory` とも分ける。既定では SQLite と同じ永続の場所にあり、backend だけが mount する（[pod.md](pod.md) の「volume」）。
- ファイルは `<ID>.<拡張子>.part` に書いてから名前を変える。書きかけの写しは置き場の名前で見えない。
- Task の完了と同じ transaction で順序付きの参照だけを記録する。失敗したら、先に書いた写しを消す。会話の `assets` 行は作らず、送り手の Task からだけ読める（[a2a.md](a2a.md)）。
- 旧会話の画像の写しと SQLite の `assets` 行は残すが、新しく作らず、個人のページでも配らない。

## オーナーのログイン

[ADR-0010](adr/0010-github-oauth-for-people-tokenreview-for-a2a.md) の「ログインのセッションの寿命と cookie の扱い」をここで決める。

- natsumi のブラウザのログインの形を写す。ログインの試みごとに 1 回限りの `state` と backend 自身の PKCE の verifier を作り、GitHub の答えのアカウントを数値の user ID でオーナーと照らす。GitHub の access token は user ID を読むのに 1 回使うだけで、残さない。
- ログインの試みはメモリにだけ置く。寿命は 10 分。backend が再起動すると、途中のログインはやり直しになる。
- セッションの token は 256 bit の乱数で、SQLite には SHA-256 だけを残す。
- セッションは最後に使ってから 30 日で終わる。使うたびに終わりを延ばす（前に延ばしてから 1 時間以内なら書かない）。
- cookie は `penelope_session` の 1 つで、`Path=/`・`HttpOnly`・`SameSite=Strict`。`PENELOPE_PUBLIC_URL` が https なら `Secure` も付ける。セッションを延ばすたびに cookie も付け直す。
- 使うたびに、セッションの GitHub の user ID が今の設定のオーナーと同じかを確かめる。設定のオーナーを変えると、前のセッションは通らなくなる。
- ログアウトはセッションを取り消し、cookie を消す。

## `/memory` のコミット

[ADR-0006](adr/0006-memory-kept-compatible-without-checks-committed-outside.md) の「コミットの作者とメッセージの形」をここで決める。

- ターンの終わり（`POST /v1/turns/end`）ごとに、作業ツリーの変わったものをすべて（足したもの・変えたもの・消したもの）、検査せずにそのままコミットする。変わったものが無ければコミットしない。
- ターン末などの作者とコミッターは `PENELOPE_GIT_AUTHOR_NAME` と `PENELOPE_GIT_AUTHOR_EMAIL`。画面からの保存ではコミッターは同じで、作者だけオーナーの設定を使う。
- メッセージは、1 行目が `Turn <turn_id>`、本文が `Agent: <agent>`。サブエージェントのターンの終わりでは `<agent>` はサブエージェントの名前で、本体のターンの途中の変更も一緒に入る（[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md)）。
- 本体の夜のターンは、振り返りを含め `Night-stage: reflection`・`verifier`・`curator` のいずれかと、夜の制御の出来事の `Night: <seq>` の 2 行を末尾に付ける。棚卸しの 2 回はともに `curator`。夜の報告にある各ターンの ID から画面では中身と構成を区別する。
- ターンの終わりに `.git/HEAD` が無ければ（`.git` が無い、または Pod が別に mount した空の `.git`）、変わったものを見る前に `git init` で `main` を枝にしてリポジトリを作る。変わったものが無くても作る。`HEAD` があれば、そのリポジトリと今の枝をそのまま使う。
- git は backend の git の設定を読まない。hook も署名も使わない。作業ツリーの持ち主は sandbox のユーザーなので、その場所を `safe.directory` として渡す。
- 夜の移動に伴う参照の修正（[ADR-0052](adr/0052-repair-memory-references-after-nightly-moves.md)）は、整理係のターンとは別に `POST /v1/memory/repairs` でコミットする。runner が指定したパスだけを Git のパターンとして解釈せずに指定する。題は `Runner: repair memory references`、本文は `"古いパス" → "新しいパス"` の一覧（各パスは JSON 文字列）。要求に `night` があれば `Night-stage: reference-repair`・`Night: <seq>`・`Repair-turn: <turn_id>` を末尾に付ける。整理係ターンの変更量には加えない。
- このほかに、起動のときにアバターを写したら、`avatar/` だけをコミットする（上の「アバター」）。たんすを記憶から移すときは、消すパスだけをコミットする（上の「記憶からたんすを移す」）。backend がターンの途中に作業ツリーへ書くことは、ほかに無い。
- コミットは 1 つずつ順に行う。本体の夜のターンは、次のコミットに進む前に、そのコミットの差分から変わったファイルと増減した行を数える。移動は削除と追加として数え、バイナリはファイル数にだけ含める。コミットが不要なら、変更量は 0 である。計測に失敗してもコミットは失敗にしない。
- コミットに失敗したら `500` で答える。変わったものは作業ツリーに残り、次のターンの終わりにコミットされる。
- 夜の切り替えの報告を受けた後、backend は同じ待ち行列で `git gc` を実行する（backend の起動中に 24 時間に 1 回まで）。夜の報告は完了を待たず、失敗は Git の出力を含まない 1 行だけをログに残す。コミット時に Git が自動で走らせる保守は無効にし、到達不能なオブジェクトの有効期限は Git の既定を使う。新しい pack と index は共有グループで読めるようにし、sandbox の `.git` の mount は読み取り専用のままとする。

画面からの保存（[ADR-0057](adr/0057-edit-existing-memory-in-the-backend.md)）のコミットの題は `Owner: save memory file`、本文は無し。この印を持つコミットは、作者がオーナーの設定に合えば、backend とメールが同じでも履歴で `owner` とする。

- 同じコミットの待ち行列の中で、起点と HEAD の通常ファイルの blob と Git のモードを比べ、作業ツリーのバイトと実行ビットを確かめる。Linux のディレクトリのファイル記述子を使い、途中の成分を含めシンボリックリンクをたどらない。
- HEAD を起点とした一時 index で対象のパスだけのコミットを組み立てる。作業ツリーを再確認してから HEAD を進める。HEAD の更新に失敗しても、オーナーの本文は作業ツリーに残らない。
- HEAD を進めた後、作業ツリーがまだ起点と一致する場合だけ、同じマウントにある `.git/` の一時ファイルを移して置き換える。対象のパスの index は HEAD にそろえる。sandbox は待ち行列でロックしない。比較で見つけた sandbox の変更は残し、次のターン末にオーナーの版の上にコミットする。置換の直前の比較から置換までの同時書き込みまでは排除できない。
- 置換したファイルは backend の UID と記憶の共有グループで、通常は 0660、もともと実行可能なら 0770 とする。Pod の共有グループは 2000、backend の umask は 007。
- 起動時、HEAD が上記の題を持ち、親との間で変わった通常ファイルが 1 パスだけなら、そのパスの index と作業ツリーを確かめる。index の blob とモード、作業ツリーのバイトと実行ビットがすべて親の版に一致する場合だけ、HEAD の版で置き換えて index をそろえる。復旧処理が失敗しても、機密を含まない 1 行をログに残して起動を続ける。
- Git の ref の更新・作業ツリーの置換・index の更新は別の操作である。置換でエラーが起きたら、HEAD が今回の保存のままであることを条件に、元の版に戻す。戻せなかった場合は次の起動時に上記の条件で復旧を試みる。途中で失敗した場合は機密を含まない `500` とし、クライアントは再試行の前に確定版を読み直す。本文と Git の出力はログに載せない。

## コミット済みの記憶の閲覧

[ADR-0056](adr/0056-read-committed-memory.md)、[ADR-0058](adr/0058-read-memory-history-on-demand.md) と [UI API の「記憶」](ui-api.md#記憶)。 `packages/backend/src/memory-view.ts` が Git と活動の記録を読み合わせる。

- Git の要求は先に取得した HEAD のハッシュを使い、作業ツリーと index は読まない。明示的な版・変更の ID は現在の HEAD の第一親の履歴にあるものだけを受け付ける。
- 変更一覧はコミット情報だけで時刻順に並べ、パスの変更を確認してページを選ぶ。追加・削除行数は返す変更だけを計算する。日別のファイル数のため、ページに現れる日のうち同じ書き手の絞り込みに当たるページ外の変更にも、行数を計算せずに移動の検出を行う。ファイルの履歴と件数は対象のパスから求める。夜の変更はコミットの印と活動の記録に対応するものに絞る。目安を超えた夜は各夜の終わりの版にある毎回読むファイルの大きさから求める。
- ファイル一覧の最終変更は起動直後に裏で第一親をパスだけで走査し、メモリに持つ。準備中に要求が来たら同じ走査を待つ。コミットの後は前の HEAD に接続する続きだけを読み、枝の切り替えなどで接続しなければ作り直す。SQLite にコミットの写しは持たない。ファイルの一覧には版の木をまとめて読む。Markdown はバッチで読み、同じパス・blob のリンクの解析結果を再利用する。
- 読み取りでは Git のグローバル設定や外部差分・textconv を使わず、版に含まれる属性によっても差分の読み方を変えない。パス指定はリテラル。Git の標準出力・標準エラー・記憶の本文はログに載せない。記憶を読めない場合、UI は汎用のエラーを返し、活動の記録は記憶へのリンクだけを省く。
- 書き手はコミットの印を優先し、活動の記録からきっかけとリンク先、棚卸しの中身・構成を補う。題と印の読み書きは `packages/backend/src/memory-git.ts` に置く。
- この版より前のたんすの操作のコミットは、`Wardrobe: <操作>` と `Agent: main` の組を「エージェント」、たんすとポーズの `Owner: <操作>` を「オーナー」とする。`Avatar: wardrobe` は「仕組み」とする。変更一覧とファイルの最終変更で同じ書き手を返す。
- 印のない古い振り返りは一致するターンが分かった場合だけ夜に含める。古い Natsumi 形式など、確かな印のない履歴は、設定したオーナー作者の完全一致を除き「分からない」。記憶のコミットメッセージや Git 作者名を UI には出さない。
- 読まれた記録は最新 1 組の UTC 日付とパスだけを `memory_reads` に保存する。段のある夜の報告で読んだ最後の版は `session_rotations.memory_head` に保存する。SQLite のマイグレーションは前へだけ進める（ダウングレード用のマイグレーションは置かない）。

## 夜の切り替え

[ADR-0069](adr/0069-sleep-by-her-own-call-until-a-wake-time.md) に従い、切り替えは時刻の設定ではなく眠りの求めで始まる。

- 眠りを始めるとき、backend は切り替えの制御イベントと `sleeps` の行を同じ SQLite トランザクションで保存する。行には制御イベントの `seq`、最初に求めた時刻、求めた側、予定の起きる時刻、切り替えが済んだ時刻、実際に起きた時刻がある。
- 起きた時刻が入れば「起きている」。起きる前は、切り替えが済むまでは「寝つく間」、済めば「寝ている」。未完了の眠りがなければ「起きている」。本体か安全網が求めた眠りでは、寝つく間に本体の `sleep` で起床予定を置き直せる。最初の `requested_by` は変えない。
- runner は今のターンを終えてから、振り返り、照合係、整理係、新しいセッションの順に進める（[ADR-0044](adr/0044-check-memory-against-records-before-nightly-organization.md)）。`POST /v1/sessions/rotated` の結果を活動の記録に残す。未完了の切り替えは最も古い制御イベントだけを渡し、ack がなければ渡し直す。新しいセッションが始まったという知らせで、その時点までの未完了の眠りを切り替え済みにし、対応する制御イベントを ack する。
- 起きる時刻には、切り替えが未完了でも配送を再開する。backend のプロセスが動いていない間に時刻を過ぎていた場合は再起動時に起きる。backend は起きた時刻、眠気のリセット、保留中の `batch` の解放を同じトランザクションで保存する。`wake` は続けて列に入れる。通知を書けなかった場合は次の確かめで再試行し、そのために配送を止めない。
- [ADR-0091](adr/0091-let-the-owner-wake-a-sleeping-agent.md) により、オーナーは切り替え済みでまだ予定時刻に達していない眠りを [UI API](ui-api.md#今の様子) から終えられる。要求の `wake_at` は現在の起床予定と同じ時刻でなければならない。家から中継するプラグインは [取り込み口の `POST /v1/wake`](events.md#receivers-のプラグイン用の口) に同じ `wake_at` を渡す。この操作は取り込み口の Unix socket に限り、sandbox 用の socket や TCP では受けない。定刻と同じ処理を使い、予定の起きる時刻は記録に残す。実際の起きた時刻がそれより早い場合にだけ `wake` に `woken_by: "owner"` を付ける。通知の再試行にも同じ記録を使う。
- 起きているとき、眠気が設定の限界を超えたら安全網が既定の睡眠時間で同じ操作を行う。起動時、ターンの終了時と定期的に判定する。既定の限界は振り返りのためにコンテキストの余裕を残す。
- 前に成功した棚卸しの `review_date` と、今回眠りを求めた配置の時間帯での日付の差が 7 日以上なら、棚卸しにする。完了報告の時刻から 7×24 時間を数えるのではない。成功の記録がなければ最初の眠りで棚卸しをし、失敗では基準を進めない。制御イベントの `review_date` は、その眠りを求めた現地の日付。

### 分割と片付けの記録

[ADR-0161](adr/0161-index-tidy-and-split-memory-at-night.md) の仕様（未実装）。分割は整理係の仕事なので、`turns.stage` とコミットの印は `curator` のままにする。新しい段や DB の移行は要らない。

- [分割の結果](sandbox-api.md#分割の結果)の任意の `splits` は、件数、成否、ID と整理係全体の成否との整合を確かめ、分割が一つでも失敗しているのに段が成功のときなど、不正なら `400`。`ActivityRecord.stagesKept` は `session_rotations.stages` の `curator` に順に保存する。各ターンに今回の `main`・夜の `seq`・段・ID が一致した変更量だけを付ける。段の変更量は分割と日次、または分割と中身・構成の全件を計測できたときだけ合計する。棚卸しの最後のターンを二重に足さない。欄がなければ従来どおり。
- `Sleep.beginSleep` は `curator.review` があり `curator.result` が `done` の夜を棚卸しの基準にする。分割失敗の夜も後のターンを記録し、夜の失敗は 1 件とする。
- 片付けでどこをなぜ見たかは、整理係のターンの最後の `message` に残す。既存の活動の記録の保持期間と送信失敗時の扱いに従う。段の失敗理由や新しい列に複写しない。

### 要約の記録

[ADR-0154](adr/0154-carry-recent-events-and-routines-into-the-main-session.md)。有効な配置では整理係と新しいセッションの間に要約係が入る。[runner の知らせ](sandbox-api.md#要約のターンと段の結果)を次のように扱う。

- 要約係の変更もターン末に通常どおりコミットし、`Night-stage: summarizer` と `Night: <seq>` を付ける。本文をログ、失敗理由、段の結果に残さない。
- `packages/backend/src/db.ts` の `MIGRATIONS` に 1 件足す。照合係を足した版 9 と同じく、既存の行、`memory_change` を含む列と索引を保って `turns` を作り直し、`stage` の CHECK に `summarizer` を加える。設定の有無によらず DB の版が 1 つ上がる。移行は一方通行なので反映前にバックアップを取り、旧版に戻すときは DB も戻す。
- `session_rotations.stages` の JSON に報告された `summarizer` をそのままの順で持つ。今回の `main`・夜の `seq`・段・`turn_id` が一致したターンの変更量だけを各仕事に付ける。全件で計測できた場合だけ段にも合計を付ける。仕事のない段には付けない。段の失敗は夜の失敗に数え、眠りの完了と棚卸しの成否の判定には使わない。
- 欄がない夜はそのまま扱う。無効な配置も同じ形なので、旧記録専用の読み替えや書き戻しは要らない。runner と backend は同じ版で使う。版差のためだけの分岐を置く場合は [ADR-0109](adr/0109-mark-compat-branches-with-the-version-to-remove-them.md) に従い、次の minor で外す。ディスク上の分岐なら新しい形を見分ける条件も記す。

### オーナーが寝かせる

[取り込み口の `POST /v1/owner-sleep`](events.md#receivers-のプラグイン用の口) でだけ受ける。UI、コンソール、sandbox にはこの口を置かない。起床と同じく receivers の接続の種類のプラグインが中継できる。backend は居場所やオーナーの識別子を受け取らない。

1. 本文の形を確かめたら、期限、停止、眠りの状態より先に、`events` に `source = "control"`、`id = "sleep@<要求 UUID>"` の行があるかを調べる。あれば受理済みなので何も変えず `204` を返す。受理の応答を失い、次の同期までに 4 段が済んで個人のページから起こされた場合、期限内でも再び `awake` になっているためである。
2. 未受理なら、処理時点が `expires_at` と `wake_at` より前で、定刻の起床を反映した後に停止中でなく `awake` のときだけ受ける。それ以外は `409` を返す。拒否は記録しない。拒否の応答を失って期限内に再送されたら、その時点の状態で判定する。
3. 本体と同じ入口で、起床予定を backend の受付から `PENELOPE_SLEEP_MAX_MINUTES` 分先までに丸める。制御イベントと `requested_by = "owner"` の眠りを同じトランザクションで保存し、`204` を返す。制御イベントには手順 1 の ID を使う。`Queue.accept` が `duplicate: true` を返した場合も、`sleeps` に行を足さず `204` を返す。

オーナーが寝かせた場合は、寝つく間の本体の `sleep` を `409` で断り、オーナーが決めた起床予定を変えない。丸めた後の予定は状態の読み口の `sleep.wake_at` で伝える。[起きたときの出来事](events.md#起きたときの出来事)には、オーナーが寝かせた印と、予定より早く起こした印を別々に付ける。

### 版を上げるとき

スキーマ 26 は `sleeps.requested_by` の CHECK に `owner` を加える。表を作り直し、`control_seq`、求めた側、各時刻、`wake_notice_seq` を未完了の眠りと未送信の起床も含めてそのまま移す。外部キーと `sleeps_requested`、`sleeps_unsent_wake` の索引を保つ。求めた側を別の印との組み合わせで表さず、指標も起床もこの欄から読む。

移行は一方通行で、旧版は新しい DB を開けない。移行前にバックアップを取り、切り戻し時はそのバックアップを戻す。バックアップ後に受けた出来事や眠りの記録は戻らない。

スキーマ 18 は眠りの記録を加え、旧版の眠気の起点を捨てる。旧設定が作った未 ack の夜の制御イベントは取り消す。それ以外の待ち行列と過去の切り替えの記録は残す。新版は起きている状態から始まる。`PENELOPE_AWAKE_HOURS`、`PENELOPE_NIGHTLY_CRON`、`PENELOPE_REVIEW_WEEKDAY` は、配置に残っていても読まない。

旧版の backend はスキーマ 18 を開けない。旧版に戻す場合は、移行前の SQLite のバックアップを復元する。

## 活動の記録

[ADR-0038](adr/0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) の、backend が持つ記録の形と、消し方を決める。UI に出す形は [ui-api.md](ui-api.md) の「活動の記録」、runner が送るものは [sandbox-api.md](sandbox-api.md) の「ターンの結果ときっかけ」と「セッションの切り替えの知らせ」にある。コードは `packages/backend/src/record.ts`。

### 表

- `turns`: 1 ターン 1 行。途中経過の `turn_start`（始まり）・`tool_call`（ツールの回数）・`turn_end`（終わり）と、ターンの終わりの口（結果・理由・きっかけ・夜の段）から作る。始まりを受けていないターンも、最初に受けたものの時刻で行を作る。きっかけは、ターンの終わりで受けた `seq` を出来事の列と引き合わせ、`source`・`stream`・`summary` を写して持つ。出来事の列の行が後で消えても、きっかけは残るようにするためである。
- 家への返事は、途中経過の `house_reply` が持つ `turn_id` と `speech_id` でターンに結び付ける。発言 ID と件数はターンの要約と同じ期間残す。以前の会話履歴に結び付いた返事も件数に含める。
- 夜のターンの `turns.memory_change` には、コミットのファイル数と増減行数、振り返りに限りルートの `handoff.md` が変わったかを持つ。記憶の本文・ファイル名・コミットメッセージはここに残さない。
- runner は `Night-stage: verifier`・`curator` の印で、夜の係が最後に書いた日を見取り図に出す。振り返りと参照の修正はここには数えない。
- `session_rotations`: 夜の切り替えの知らせ 1 回が 1 行。夜の制御の出来事の `seq`（同じ `seq` は 1 行で、後の知らせが置き換える）、段の結果の JSON、眠りを求めた時刻（出来事の `occurred_at`）、始まり（その夜の段のターンの最初の始まり、無ければ知らせの時刻）、段に失敗があるかを持つ。段の知らせにあるターン ID が同じ夜の同じ段に一致したときだけ、そのターンの変更量を段の JSON に写す。前の試行の変更量は引き継がない。毎回読む層の超過、対象から外れた未照合の記録の件数、棚卸しの各ターンの ID・成否・理由・変更量もこの JSON に足す。記憶の画面が夜の最後の版を区別するため、段を報告したときに読んだ HEAD は `memory_head` に別に持つ。棚卸しの詳細では、同じ夜の整理係に属する、知らせに記された ID のターンだけを返す。
- `record_jobs`: 裏の仕事の終わり 1 件が 1 行。終わりの出来事の `payload` から、コマンドの頭・始まり・終わり・秒・終わり方・exit code・シグナル・失敗か・受けた時刻を写す。
- `record_state`: 記録が始まった時刻（オーナーがまだ見ていないときの基準）と、オーナーが記録を開いた時刻（オーナーの GitHub の user ID ごと）。
- 閉じたサブエージェントは、`sub_agents` の閉じた行を使う。閉じた時刻は、閉じた知らせを受けた時刻（`updated_at`）である。
- 眠れなかった眠りは、求めた時刻から `PENELOPE_SLEEP_REPORT_TIMEOUT_MINUTES` が過ぎても、対応する `seq` の知らせが `session_rotations` に無いもの。読むときに `sleeps` と切り替えの記録から引く。遅れて知らせが来れば、切り替えの結果を代わりに出す。

### この版より前の記録

- 版 7 に上げるとき、それまでの途中経過から `turns` を作る。結果ときっかけは分からない（UI では `unknown`）。終わりの無いターンのうち、同じエージェントの後のターンがあるものは `stopped` にする。
- 会話の履歴の返事は、その時刻が始まりと終わりの間にある本体のターンに結び付ける。
- それまでの裏の仕事の終わりの出来事から `record_jobs` を作る。
- 段の結果を持たない `session_rotations` の行は、段の結果の分からない夜として出る。段を持つ旧行は、照合係を `skipped` として出す。
- スキーマ 9 は `turns.stage` に `verifier` を認めるため、既存の行とインデックスを保って `turns` を作り直す。移行は一方通行で、旧版の backend はスキーマ 9 を開かない。旧版へ戻すには移行前の DB のバックアップが必要である。
- スキーマ 10 は `turns.memory_change` を足す。古い行は未計測のまま（0 にはしない）。移行は一方通行で、旧版に戻すには移行前の DB のバックアップが必要である。

### 消す

- 途中経過（`activities`）は 30 日（`RECORD_FLOW_DAYS`）、`turns`・`session_rotations`・`record_jobs`・閉じた `sub_agents`・`sleeps` は 1 年（`RECORD_SUMMARY_DAYS`）を過ぎたら消す。現在の眠りと直近に起きた眠りは、状態と起点を求めるために残す。
- 消すのは、立ち上がったときと、その後 1 時間ごとである。1 回の DELETE は 500 行までにし、その間に event loop を譲る。SQLite は 1 つの接続で、読み書きは同じ event loop で順に回るので、ひとつの DELETE の間だけ待たせる。
- 消した場所は SQLite のファイルの中で使い回され、ファイルは小さくならない（`VACUUM` はしない）。
- 途中経過が消えたターンは、`turns` の行が残り、UI に「流れは消えた」と出る（`expired`）。
- 会話の履歴の `turn_id` は、ターンの行が消えても残す。

### まだ見ていない失敗

- 数え方と読み方は [ui-api.md](ui-api.md) の「まだ見ていない失敗と「見た」」。backend は数を流れで送らない。Web UI が `GET /api/record/unseen` を読むたびに数える。

### 失敗したとき

- 記録に残すときの誤りは、ログに 1 行書くだけで、その要求（途中経過、ターンの終わり、裏の仕事の終わり、切り替えの知らせ）は断らない。
- 消す仕事が失敗したら、ログに書いて、次の 1 時間でまた消す。

## 使用量

配置の SQLite に、[runner の報告](sandbox-api.md#使用量)から日計と累計を別々に作る。[ADR-0148](adr/0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md) の日計は[個人のページの使用量](ui-api.md#使用量)だけに、累計は [metrics](#使用量と-claude-の枠) だけに返す。活動の記録とは結び付けない。

### 表と移行

- `usage_daily` は `day`（`YYYY-MM-DD`）・`model`・`purpose`・`priced` の組を主キーとする。`priced` は `usd` があれば 1、`null` なら 0。同じ日・モデル・使いみちで単価の有無が変わっても、額から除いた量が分かるように別々に足す。入力・出力・キャッシュ読み・書きのトークン数は整数、各ドル額は `REAL` で持つ。単価なしの 4 つの額は `NULL`。受けた小数をセントに丸めない。
- `usage_receipts` は受領した `report_id` を主キーとし、最初の受領時刻 `received_at`（UTC）を持つ。個々の返事、報告の本文、モデルの単価、セッションやターンの ID は保存しない。
- スキーマ 27 は `packages/backend/src/db.ts` の `MIGRATIONS` に 1 件追加し、2 表を作る。移行は一方通行で、旧版の backend はスキーマ 27 を開かない。旧版へ戻すには移行前の DB のバックアップが必要である。
- DB の移行では過去の使用量を埋めない。runner がセッションの記録を読み進めた分から日計に入る。

### 受領と保存期間

1. 1 回の報告を 1 つのトランザクションで扱う。`report_id` が `usage_receipts` にあれば何も変えず `204` を返す。無ければ ID と受領時刻を保存し、各 `ended_at` を backend の配置の時間帯で暦日に直す。例えば `Asia/Tokyo` では `2026-12-01T15:00:00Z` を 12 月 2 日に数える。保存した日は後で時間帯を変えても動かさない。
2. `Usage.record` は `usage_receipts` に ID を挿入できたときだけ、同じトランザクションで日計と[累計](#累計の開始と加算)を更新する。日計には期限内の分を主キーごとに足す。どちらにも加算しない報告でも ID を残す。失敗したら ID の保存と両方の加算を取り消す。確定後にだけ `204` を返す。
3. 日計の保存期間は配置の今日とその前の 364 暦日。期間より古い分は受領時に足さず、読み出しでも除く。`since` は指定期間で絞る前に、保存期間内の最初の日計から求める。未来の日付はその日まで読み出さない。
4. 起動時と 1 時間ごとに、期限を過ぎた `usage_daily` と、受領から 30 日を過ぎた `usage_receipts` を 1 回 500 行までに分けて消す。失敗したら次回に続ける。ID を消した後の再送は新しい報告として扱うため、日計と累計で二重になり得る。

### 累計の開始と加算

版 29 は `MIGRATIONS` の末尾に 1 件足し、次の 2 表を空で作る。版 28 の表は変えず、日計の合計や過去の報告からは埋めない。版 28 までの backend は版 29 を開かない。旧版に戻すときは移行前の DB に戻す。

| 表 | 主キー | 値 |
| --- | --- | --- |
| `usage_start` | `singleton`（1 のみ） | `started_at`（UTC、ミリ秒精度） |
| `usage_totals` | `model`, `purpose` | `usage_daily` と同じ 4 種のトークン数と額。トークンは単価の有無を問わず加算する。額は最初の単価ありの分が届くまで 4 欄とも `NULL`。以後、単価なしの分では変えない |

1. 版 29 以降で初めて metrics を有効にして起動するとき、報告を受け付ける前に `started_at` を 1 回だけ保存する。以降は待ち受けを一時的に閉じても加算を続ける。この 2 表には日計や受領 ID の保存期限を適用しない。
2. 日計の期限とは別に、各行の `ended_at` が `started_at` 以降の分だけを[ラベルの規則](#使用量と-claude-の枠)に従って順に累計に足す。暦日や文字列ではなく瞬間で比べる。開始前と開始後の行を含む報告でも行ごとに分ける。開始時刻が未設定なら日計だけを処理する。

### バックアップからの復元

計測開始後の DB には開始時刻・累計・保存期間内の受領 ID が一緒に残る。復元時に HOME の読み取り位置から開始時刻を求め直さない。開始前の DB に戻したときだけ、新しく計測を始める。古い DB への復元で値が下がったときは counter のリセットとして扱う。

SQLite と HOME は同じ瞬間の写しとは限らない。復元後も通常どおり報告 ID で受領する。

- DB が古ければ、その間に受領して runner が読み取り位置を進めた分は日計と累計から欠ける。受け入れ条件は、DB が 10 件目まで、HOME が 12 件目からの状態でも、11 件目を待たず 12 件目を加算して `204` を返し、以後も記録が続くこと。
- HOME が古ければ、送信中の報告は同じ ID で再送するので、受領の記録が残っていれば二重にならない。初回の取り込み途中など、ID を作る前の位置に戻って読み直した行は、別の ID で届いて日計と累計で二重になり得る。計測開始前の行はこの場合も累計に入らない。

## 眠気

[ADR-0068](adr/0068-sleepiness-as-one-value-with-its-facts.md) の眠気は、どの配置でも backend が同じ式で計算する。

- `awake_seconds` は、直近の実際に起きた時刻からの秒数。まだ眠っていなければ、この版の初回起動時から数える。寝つく間と寝ている間は、求めた時点から増やさない。
- 時間の割合は `awake_seconds / 86_400`、コンテキストの割合は `context.tokens / context.context_window`。大きい方の割合に 100 を掛け、小数を切り捨て、100 を上限とする。コンテキストの報告が無ければ時間の割合だけを使う。時間だけでも 24 時間で 100 になる。
- 起きている間に記録した最高値より小さければ、最高値を使う。起きた時点で最高値と直近のコンテキストを消す。切り替えが起床より遅れたときは、切り替えの完了時にも最高値と古いセッションのコンテキストを消す。起きた時刻は変えない。
- runner と UI は、同じ計算結果を元の事実と一緒に `AgentStatus` として受け取る。heartbeat と `wake` には列に入れた時点の結果を保存する。

## 気分

[ADR-0070](adr/0070-a-mood-she-sets-that-lasts.md) の気分は、`mood` ツールが保存した最後の文である。眠り、セッションの切り替え、backend の再起動をまたいで続く。返事の表情や眠気、眠りの状態には影響しない。

runner と UI は `AgentStatus.mood` で現在の文を読む。heartbeat と `wake` には列に入れた時点の文が残る。metrics には出さない。

スキーマ 19 は既存の `sleepiness` の 1 行に、空を許す `mood` 列を足す。既存の状態は変えない。スキーマを戻す移行はなく、旧版の backend は移行後のデータベースを開けない。

[ADR-0093](adr/0093-add-a-face-to-the-mood.md) の気分の顔は、`mood` が文と一緒に保存する表情の 1 つである。文と同じく、眠り、セッションの切り替え、backend の再起動をまたいで続く。`mood` は顔を必須とする。保存済みの気分に顔が無ければ `null` のまま読める。runner と UI は `AgentStatus.mood_face` で読む。heartbeat と `wake` には列に入れた時点の値が残る。metrics には出さない。backend は、気分の顔から何も決めない。

スキーマ 20 は同じ行に、空を許す `mood_face` 列を足す。既存の気分の顔は `NULL` である。移行は一方通行で、旧版の backend は移行後のデータベースを開けない。

## いまの服

[ADR-0092](adr/0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md) のいまの服は、SQLite の `wardrobe.wearing` が指す服である（[ADR-0120](adr/0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)）。runner、UI、receivers のプラグインは `AgentStatus.outfit`（`{id, name}` か `null`）で読む。heartbeat と `wake` には列に入れた時点の値が残る。metrics には出さない。

`avatar_revision` は描画の版で、小文字 16 進 64 文字か `null` である。記憶の HEAD の `avatar/` の Git ツリー ID（体の線と描画の既定を読んだ版。`figure_revision`）と、たんすの中身（`wearing`、服とポーズの案の並びと全部の欄、見本の SHA-256）を 1 つの JSON にした値の SHA-256 である。どちらかが変われば変わり、同じ中身なら backend を再起動しても同じ値になる。確定済みの記憶に `avatar/appearance.yaml` が無いか、たんすをまだ取り込んでいなければ、`avatar_revision` も `figure_revision` も `null`。家への同期、描き手の材料、たんすの一覧の照合に使う。Git のツリー ID ではないので、値から記憶を引かない。

backend は、起動のとき、`/memory` のコミットが `avatar/` を変えたとき、たんすの操作を確定したとき、移し方でたんすを取り込んだときに、記憶の HEAD の `avatar/` ツリーと SQLite のたんすから `outfit`・`avatar_revision`・`figure_revision`・`wardrobe_view`・たんすの一覧・見本の参照を組み立て、1 組として置き換える。status、取り込み口の[写真用 status](events.md#receivers-のプラグイン用の口)、sandbox 向けの `GET /v1/wardrobe` はこの組から読む。作業ツリー、index、描き手の報告は出所にしない。決まった姿が無い、たんすが無い、`wearing` が `null` のときは `outfit: null`。体の線か描画の既定を確定できないときは `wardrobe_view: null` にし、以前の一覧を流用しない。receivers が読む[たんすの一覧](events.md#確定済みの写真用-status-と見本)もこの組から作り、写真用 status には載せない。

## heartbeat

[ADR-0031](adr/0031-a-heartbeat-event-after-quiet-minutes-in-awake-hours.md) と [ADR-0055](adr/0055-show-unfinished-work-in-heartbeats.md) の、backend が何もない時間に入れる出来事の細部を決める。形は [events.md](events.md) の「heartbeat の出来事」。

- `PENELOPE_HEARTBEAT_MINUTES`（テストでは `PENELOPE_HEARTBEAT_SECONDS`）があるときだけ動く。既定は無し（切ってある）。
- 本体の最後の `turn_end` から待つ。まだターンが無ければ、backend が立ち上がった時刻から数える。
- 基準を N 分とすると、`PENELOPE_HEARTBEAT_JITTER_MINUTES`（J）が無いか 0 なら毎回 N 分待つ。J が正なら、数え始めるたびに N−J 分から N+J 分までの整数の分を、両端を含めて同じ確率で 1 つ選ぶ（[ADR-0126](adr/0126-choose-the-heartbeat-wait-once-per-quiet-period.md)）。例えば N=30、J=10 なら 20〜40 分になる。
- 選んだ待ち時間は次の `turn_end` まで変えない。backend が再起動したときは、記録に残る最後の `turn_end` から数え、待ち時間は選び直す。
- backend は 15 秒ごとに確かめ、次のすべてが揃えば heartbeat の出来事を 1 件入れる。待ち時間が 1 分より短いとき（テストだけ）は 1 秒ごとに確かめる。
  - 本体が起きている。寝つく間と寝ている間は入れない。
  - 本体（`main`）が待っている。途中経過の記録の最後が `turn_end` か、まだ記録が無い（「状態」）。
  - その回の待ち時間以上がたっている。
  - 渡す時が来ていて ack の無い出来事が 1 つも無い。渡す前のもの、渡してターンがまだ終わっていないものの両方を含む。`batch` で待っている途中のものは数えない。
- 最後の条件で、次のときには入れない。
  - 前の heartbeat を runner がまだ取っていない、またはそのターンが終わっていない。heartbeat は積み重ならない。
  - オーナーのメッセージなど、ターンを始める出来事が渡るのを待っている。
  - 夜の切り替えの間。制御の出来事は、新しいセッションが始まってから ack されるので、振り返り・照合・整理のターンの合い間にも入らない。
- サブエージェントのターンは数えない。本体の記録だけを見る。
- heartbeat のターンが終わると、その `turn_end` からまた数える。
- `/sources` に書けずに入れられなかったときは、次の 15 秒で入れ直す。

### 残っている仕事

- 列に入れるときに、期限内の A2A の `working`・`input-required` の Task を採る。期限と返事の宛先は送り手の最後のメッセージを基準にし、Task の状態はこの読み取りでは変えない。
- heartbeat・`wake`・`resume` は同じ種類の残っている仕事を載せる。失敗は、前の heartbeat・`wake`・`resume` を列に入れた時刻より後に backend が知ったものを採る。どれも無ければ、heartbeat は入れる時刻からその回の待ち時間だけさかのぼった時刻、`wake` は眠りを求めた時刻、`resume` は止めた時刻を基準にする。同時刻は含めない。
- 対象は `failed` の通常のターン（本体・サブエージェント）と、記録上失敗した裏の仕事（非ゼロ終了、タイムアウト、外部からのシグナル）。中断、夜の切り替えとその段のターン、眠れなかった眠りは含めない。
- 種類ごとに最大 5 件を `pending` に入れ、残りは件数だけを添える。取得できない種類はログに残して省く。出来事の配送は続ける。配送し直すときは列に入れた時点の内容を再び渡す。

## 予約

- 予約は SQLite に置き、次に来る時刻を持つ。backend は 15 秒ごとに、時刻の来た予約を出来事にする。
- 出来事の `id` は `<予約の ID>@<時刻>`、`occurred_at` は予約の時刻である。
- cron の予約は、出来事にしたら次の時刻に進める。backend が止まっていて何回分かを過ぎたときも、出来事は 1 つだけにする。1 回の予約は、出来事にしたら消す。
- `/sources` に書けずに出来事にできなかった予約は、そのまま残し、次の 15 秒で入れ直す。
