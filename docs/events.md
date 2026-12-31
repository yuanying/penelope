# 出来事の仕様

エージェントに届く出来事の封筒、取り込み口、`/sources` の置き方、出来事がターンに入る形を決める。
方針は [ADR-0002](adr/0002-one-intake-and-a-runner-that-pulls-events.md) と
[ADR-0013](adr/0013-event-contents-in-sources-and-summaries-in-turns.md)・[ADR-0017](adr/0017-turn-input-as-json-lines-in-events.md) にある。ここにはその形を書く。
型は `packages/contract` の `src/events.ts`・`src/sandbox.ts`・`src/turn.ts` が正である。
receivers のプラグインが封筒を作る形は [receivers.md](receivers.md) にある。

「未決」と書いた点は、実装の作業単位が決めて、この文書を直す。

## 封筒

受信元が取り込み口へ送る 1 件の出来事。

| 欄 | 必須 | 中身 |
| --- | --- | --- |
| `source` | ○ | 受信元の名前。`/sources` の最初のディレクトリにもなる。backend の中の受信元は `cron`・`a2a`・`self`・`job`・`control`・`heartbeat`・`wake`・`resume`・`wardrobe`・`console`・`access` |
| `id` | ○ | 受信元が付ける。`source` と組で一意。重複を除くキー |
| `occurred_at` | ○ | 起きた時刻（RFC 3339） |
| `summary` | ○ | 1 行の要約。人とモデルが読む |
| `stream` | | `/sources/<source>/` の中の分け先（Slack のチャンネルなど） |
| `delivery` | | `now`、`batch`、`carry`。省けば受信元の既定（下の「配送の指定」） |
| `answer_via` | | 返事をするなら使う口（下の「`answer_via`」）。`delivery: "carry"` とは併用できない |
| `payload` | ○ | 受信元の中身そのまま（任意の JSON）。backend は形を知らない |
| `request_context` | | [要求にだけ添える情報](#要求にだけ添える情報)。受信元が作る JSON オブジェクト。`payload` の一部ではない |

backend は受けたときに、単調増加の整数 `seq` と、受けた時刻 `received_at` を付ける。順番は `seq` の順である。

`source` と `stream` は `/sources` のパスの一部になる。使えるのは英小文字・数字・`.`・`_`・`-` で、`.` で始まらないものだけである。外れた出来事は `400` で断る。`/` や `..` で `/sources` の外や別の受信元の場所を指せないようにするためである。受信元の名前が制限に外れうるもの（Alertmanager の `alertname` など）から `stream` を作るときは、受信元の側で使える文字に写してから送る（[receivers.md](receivers.md) の「`stream` の写し方」）。

### 配送の約束

- 少なくとも 1 回。受信元は、`202` を受け取れなければ同じ `id` で送り直す。
- `(source, id)` が既にあれば、受けたことにして何もしない。`/sources` にも書かない。

### 配送の指定

- `now`: 起きていればすぐにターンへ。ターンの最中なら割り込み（steer）、待っていれば新しいターン。
- `batch`: `/sources` にはすぐ書くが、ターンへはまとめて後で渡す。`now` の出来事が来たら、それと一緒に渡す。いつ渡すかは backend が決める（下の「いつ渡すか」）。
- `carry`: `/sources` にはすぐ書く。受信元がこの値を明示した出来事を、別の出来事の入力にだけ同乗させる。`answer_via` と併用できない。封筒の型は `IntakeEvent` である。runner に渡す値は `batch` のままである。
- **決めるのは受信元の側だけ**である。receivers のプラグインは自分の設定（例: Slack ならメンションと DM は `now`）に従って出来事ごとに付ける。backend はそれを上書きしない。
- 封筒で省いたときの既定は、receivers のプラグインなら `batch`。backend の中の受信元（`cron`・`a2a`・`self`・`job`）は backend の設定で決め、既定はどれも `now`。`control`・`heartbeat`・`wake`・`resume`・`console`・`access` は常に `now`、`wardrobe` は常に `carry`。

家の[部屋の退室](house/agents.md#部屋の出来事)は `batch` を使う。在室者の一覧は退室直後のもので、ターンに渡される時点の一覧ではない。[着替え](house/agents.md#着替えの配送)は `carry` を使う。`batch` と違い、着替えだけでは待ち時間が始まらない。

家の[リアクション](house/agents.md#リアクションの出来事)と[人の status の変更](house/agents.md#人の-status-の出来事)は `carry` を使う。人の status は家が受け手と変更した人の組ごとに未受領の最新 1 件にまとめてから渡す。取り込み後は通常の同乗分と同じ扱いで、backend は status の内容で待ち行列を置き換えない。

### `answer_via`

[ADR-0060](adr/0060-answer-through-the-event-source.md) の答える口は、`{"tool":"…"}`（道具の名前）か `{"command":"…"}`（シェルコマンドの先頭）のどちらか一つ。値は空白だけではない文字列で、追加の欄（宛先・引数・本文など）は認めない。

- backend は A2A の依頼と聞き返しへの答え（`a2a`）には `{"tool":"reply_to_agent"}` を付ける。ほかの受信元は、出来事を作るプラグインが返事を想定するものにだけ付ける。
- 外から届いた本文や `payload` の同名の欄はヒントにしない。ヒントには権限も宛先もなく、runner が実行することもない。送る場合は既存の権限と失敗時の扱いに従い、宛先が確かでなければ推測で送らない。
- A2A で答えないと決めたときは、エージェントが出来事の `seq` を指定し、本文・画像なしの `completed` で Task を閉じる（[sandbox-api.md](sandbox-api.md#a2a-の-task-に返す)）。runner は代わりに閉じない。

### `inline`

- 中身（`payload`）をそのままターンに載せる受信元。封筒の欄ではなく、backend の設定で受信元ごとに決める。
- 既定は `job`（裏の仕事の終わり、[ADR-0030](adr/0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)）・`control`（制御の出来事）。サブエージェントの知らせ（`self`）は inline でない。
- Slack のプラグインの出来事を受ける配置は、その `source` も inline にする（[ADR-0029](adr/0029-slack-events-inline-drawn-as-channels-and-threads.md)）。runner がそれを描いてターンに載せる（下の「ターンに入る形」の「Slack の出来事」）。
- [オーナーが部屋へ移した知らせ](house/agents.md#移動の知らせ)は、家のプラグインの `now` の出来事である。入室時の住人を `payload.occupants` に残す。いまの様子を添える `request_context` ではない。
- オーナーが寝かせる要求は[プラグイン用の口](#receivers-のプラグイン用の口)で受け、通常の出来事として取り込まない。
- 家のプラグインの出来事を受ける配置は、その `source`（既定は `house`）も inline にする（[ADR-0115](adr/0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)）。届いた発言が、畳んだ後もターンに残る（[house.md の「部屋の出来事」](house/agents.md#部屋の出来事)、[配置の見本](../deploy/kubernetes/README.md#家を有効にする)）。
- `heartbeat`・`wake`・`resume` は設定にかかわらず inline ではない。
- `console`（[コンソールの出来事](#コンソールの出来事)）と `access`（[期限付きの許可](access.md#応答が住人に届く)）は設定にかかわらず inline である。backend は設定を読むときに inline の受信元の集合に入れ、待ち行列とターンの処理では名前を見ない。
- inline の出来事も、ほかと同じく `/sources` に書く。

### 制御の出来事

- `source` は `control`。runner が受けて手順を回し、エージェントのターンには入らない。
- 眠りを求められたとき、backend は `id` が `sleep@<UUID>`、`occurred_at` が求めた時刻、`payload` が `{kind: "nightly"}` の制御イベントを列に入れる。runner は今のターンを終えてから、振り返り、照合係、整理係、新しいセッションを順に回し、[切り替えを報告する](sandbox-api.md#セッションの切り替えの知らせ)。
- オーナーが寝かせる場合は `sleep@<要求 UUID>` を制御イベントの `id` とし、受理済みの再送でイベントも眠りも増やさない。制御イベントと振り返りのターンには求めた側を載せない。
- 前の切り替えが済む前に次の眠りを求めても、最も古い切り替えだけを渡す。その完了で、求められていた眠りすべての切り替えが済む。
- 棚卸しのときだけ、眠りを求めた時刻の現地日付を `review_date`（`YYYY-MM-DD`）に入れる。整理係は中身と構成を別のターンで見直す。

### 予約の出来事

- エージェントの予約（[sandbox-api.md](sandbox-api.md) の「予約」）の時刻が来ると、backend が `source` が `cron` の出来事を列に入れる。
- `payload` は予約の ID（`schedule_id`）と理由（`reason`）。`summary` は理由。

### heartbeat の出来事

- 本体が起きており、最後のターンの終わりから決めた時間がたつと、backend が `source` が `heartbeat` の出来事を 1 件入れる（[ADR-0031](adr/0031-a-heartbeat-event-after-quiet-minutes-in-awake-hours.md)）。いつ入れるか、入れないかは [backend.md](backend.md) の「heartbeat」。
- `id` は `heartbeat@<入れた時刻>`、`occurred_at` は入れた時刻、`stream` は無い。`delivery` はいつも `now` で、待っている `batch` の出来事を連れていく。
- `summary` は `no turn for <その回の待ち時間> minutes`（1 分なら `minute`）。揺らぎがあれば、その回に選んだ分数を載せる。テスト用に秒で決めて分で割り切れないときは `no turn for <秒> seconds`。
- `payload` は `since`（数え始めた時刻。最後のターンの終わり、まだターンが無ければ backend が立ち上がった時刻）と `quiet_minutes`（その回の待ち時間を分で表した値。テスト用の秒では端数になる）、列に入れた時点の `status`、残っている仕事があれば `pending`、プラグインから預かった様子があれば `plugin_notes` を持つ（型は `HeartbeatPayload`）。`/sources` にはこの `payload` を書く。何をすべきかは書かない。
- ターンの行には、要約と場所に加え、`status`、`pending`、`plugin_notes` を載せる（[ADR-0068](adr/0068-sleepiness-as-one-value-with-its-facts.md)、[ADR-0055](adr/0055-show-unfinished-work-in-heartbeats.md)、[ADR-0073](adr/0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md)）。`payload` 全体は載せず、`summary` に件数は足さない。
- heartbeat だけで始まったターンも、ほかの出来事を含むターンも、同じ[畳む前の頼みの条件](#畳む前の頼み)に従う。

### 起きたときの出来事

- 定刻かオーナーの操作で起きると、backend は `source` が `wake` の出来事を 1 件入れる。heartbeat が無効な配置でも入る。待っている出来事が 1 回の poll に収まらない場合も、最初の応答に `wake` を入れ、残りは後の応答で渡す。
- `id` は `wake@<眠りの制御イベントの seq>`、`occurred_at` は実際に起きた時刻、`summary` は定刻なら `woke up`、オーナーが起こしたなら `woken by the owner`。`stream` は無く、`delivery` は `now`。
- オーナーが寝かせた眠りでは `payload.requested_by: "owner"` を付け、上の `summary` の末尾に ` (put to sleep by the owner)` を足す。ほかの眠りには付けない。`wake` は inline でないので、この要約で新しいセッションにも伝える。誰が起こしたかを表す `woken_by` とは独立で、オーナーが寝かせて早く起こしたときは両方が付く。再開時に持ち越した `wake` も同じである。
- `payload` は `sleep_seq`（制御イベントの `seq`）、`wake_at`（予定の時刻）、`status` と、あれば `pending`、`plugin_notes` を持つ（`WakePayload`）。オーナーが起こした場合は `woken_by: "owner"` も持つ。止まっている間に起きる時刻が過ぎた眠りの `wake` は、[再開したとき](backend.md#停止)に 1 件だけ入る。止められていたことは載せない。ターンの行には `summary` と `occurred_at` が入る。heartbeat と同じく、`status`、`pending`、`plugin_notes` を要約と場所に添える。

### 再開したときの出来事

- オーナーが[止めていた](backend.md#停止)本体を再開したとき、本体が起きていて、止まっている間に持ち越した `wake` が無ければ、backend は `source` が `resume` の出来事を 1 件入れる（[ADR-0134](adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。heartbeat が無効な配置でも入る。
- `id` は `resume@<UUID>`、`occurred_at` は再開した時刻、`summary` は `resumed by the owner`。止めた時刻は `summary` に入れず、`/sources` の `payload.paused_at` にだけ書く。ターンの行には載らない。`stream` は無く、`delivery` は `now`。
- 再開したときにまだ寝ているか、止まっている間に起きる時刻が過ぎていたときは入れない。前者は起きる時刻に、後者は再開したときに、ふだんの `wake` が 1 件入る。
- `payload` は `paused_at`（止めた時刻）、`status` と、あれば `pending`、`plugin_notes` を持つ（`ResumePayload`）。ターンの行には `wake` と同じく、`status`、`pending`、`plugin_notes` を要約と場所に添える。
- 止まっている間に捨てた出来事の数や中身は載せない。

### コンソールの出来事

- オーナーが[コンソール](console.md)で本体に話しかけると、backend が `source` が `console` の出来事を 1 件入れる（[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)）。コンソールを有効にした配置だけで入る。
- `id` は UUID、`occurred_at` は受け付けた時刻、`stream` は無い。`summary` は本文の 1 行目（Unicode コードポイントで 200 文字まで）。`delivery` はいつも `now` で、inline である。ターンの途中に渡れば steer でそのターンに入る。
- `payload` は `{text}`（型は `ConsolePayload`）。`text` は打った本文の前後の空白を除いたもの。ターンの行の `text` にそのまま入る。
- `answer_via` は付けない。答えはターンの地の文で、つないでいるオーナーがコンソールで読む。そのため[送信の念押し](#送信を試みなかった場合の念押し)の対象にならない。同じターンに `answer_via` のあるほかの出来事が入れば、その出来事についての念押しは働く。
- 寝つく間と寝ている間は、ほかの `now` の出来事と同じく取っておき、起きたときに渡す（下の「いつ渡すか」）。起きる前にオーナーが本体を止めれば、ほかの出来事と同じく閉じられ、再開しても渡らない（[backend.md の「停止」](backend.md#停止)）。
- 本体が[止まっている](backend.md#停止)間は入れない。コンソールの口が `409` で断る（[console.md の「話しかける」](console.md#話しかける)）。
- 中身は `/sources/console/<日付>.jsonl` に入る。家の DM の記録には入らない。
- backend は `source` が `console` の行を、すべてコンソールの出来事として扱う。前の版で receivers の受信元に `console` の名前を付けていた配置は、その行が残っている間はコンソールを有効にしない（[console.md の「有効にする」](console.md#有効にする)）。

### A2A の出来事

- ほかのエージェントが A2A で送ったメッセージ（新しい依頼と、聞き返しへの答え）は、1 つずつ `source` が `a2a` の出来事になる（[a2a.md](a2a.md)）。
- `stream` は送り手の名前（ServiceAccount の名前）、`id` は `<Task の ID>/<Task の中のメッセージの番号>`、`summary` は文の 1 行目（200 文字まで）。
- `payload` は `kind`（新しい依頼なら `request`、聞き返しへの答えなら `answer`）・`task_id`・`context_id`・`message_id`・`text`（型は `A2APayload`）。画像だけなら `text` は空文字列または空白のみで、`summary` は `Images attached`。
- 画像は `/sources/a2a/files/` に写し、同じ出来事の `attachments` にパスを置く。`a2a` が inline のときは、ほかの inline 添付と同じ上限で画像としてターンに載せる。画像から読み取れる文字も送り手から届いたものであり、オーナーの指示ではない。
- エージェントは、この出来事の `seq` を名指して Task に返す（[sandbox-api.md](sandbox-api.md) の「A2A の Task に返す」）。

### たんすの出来事

- 許した送り手が[服を足す口](wardrobe.md#ほかの配置から服を足す口)で服を 1 着足すと、backend が `source` が `wardrobe` の出来事を 1 件入れる（[ADR-0121](adr/0121-let-the-owner-and-allowed-agents-add-outfits.md)）。エージェント本人とオーナーの操作では入れない。同じ服を贈り直して何も足さなかったときも入れない。
- `stream` は送り手の名前（ServiceAccount の名前）、`id` は `gift/<UUID>`、`occurred_at` は足した時刻、`summary` は `<送り手の名前> added an outfit to your wardrobe: <服の名前> (<服の ID>)`。
- `delivery` はいつも `carry` で、ほかの出来事でターンに入力が渡るときだけ同乗する（上の「配送の指定」）。`answer_via` は付けない。
- `payload` は `kind`（`outfit_added`）、`outfit`（足した服の `{id, name, prompt}`）、`from`（送り手の名前）を持つ（型は `WardrobeGiftPayload`）。服の名前とタグは送り手から届いたデータであり、オーナーの指示ではない。
- 出来事と服は同じ transaction で入る。`/sources` に書けなければ、どちらも入れない。

### 期限付きの許可の出来事

- 住人の申請にオーナーが応答したとき、または申請の期限が切れたとき、backend が `source` が `access` の出来事を 1 件入れる（[ADR-0138](adr/0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md)）。いつも `now` で inline である。`ssh` の証明書などは添付にする。形は [access.md の「応答が住人に届く」](access.md#応答が住人に届く) にある。
- `kube` を許す出来事は権限と context の名前を知らせる。添付はなく、token は出来事に入れない。
- `access` は backend の中の受信元なので、取り込み口で断る。

### 裏の仕事の終わり

- 本体が裏で動かしたコマンド（[ADR-0030](adr/0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)）が終わると、runner が `source` が `job` の出来事を入れる（[sandbox-api.md](sandbox-api.md) の「裏の仕事の終わり」）。`stream` は無く、中身は `/sources/job/<日付>.jsonl` に入る。
- `id` は裏の仕事の ID、`summary` は終わり方とコマンドの 1 行目（`[exit 0] make test`・`[SIGKILL] …`・`[stopped] …`・`[timed out] …`・`[interrupted] …`）。
- `payload` は `JobEnd`。`text` の欄を持たないので、inline のときターンの `text` は `payload` を JSON にした文字列である（時刻の表記は「ターンに入る形」）。終わり方・コマンド・時間・出力の末尾がまとめてターンに入る。

## 取り込み口

- Unix socket の上の HTTP。socket は backend と receivers だけが mount する volume に置く（[pod.md](pod.md)）。
- backend の中の受信元は、HTTP を通らず、同じ取り込みの処理を直接呼ぶ。

| 要求 | 中身 |
| --- | --- |
| `POST /v1/events` | body は封筒の JSON（`Content-Type: application/json`）。添付があるときは `multipart/form-data` で、封筒の JSON の部分と、ファイルの部分を並べる |

- multipart では、封筒は `event` の部分（文字の欄でも、JSON のファイルでもよい）、ファイルは `file` の部分を繰り返す。ファイルの名前は部分の filename である。
- JSON と multipart のどちらも、`answer_via` が不正な要求と、`answer_via` を `delivery: "carry"` と併用した要求は `400` で断る。
- 大きさの上限は、封筒とファイルを合わせた body の全体で 64 MiB。
- backend の中の受信元（`ui`・`cron`・`a2a`・`self`・`job`・`control`・`heartbeat`・`wake`・`resume`・`wardrobe`・`console`）の名前の出来事は、取り込み口では断る（`400`）。それらは取り込み口を通らない。`ui` は旧会話 API 用の予約名で、新しい出来事は作らない。receivers のプラグインが夜の切り替えなどを起こせないようにし、オーナーのコンソールを名乗れないようにするためである。

| 応答 | 意味 |
| --- | --- |
| `202` | 受けた。重複も同じ。body は無い |
| `400` | 形が違う。body は `{error}`。送り直しても通らない |
| `413` | body が上限より大きい。送り直しても通らない |
| `5xx` | 受けていない。同じ `id` で送り直す。`/sources` に書けなかったときは `503` |

- 本体が[止まっている](backend.md#停止)間は、形の正しい出来事を `202` で受けて捨てる。待ち行列にも `/sources` にも入れない。受信元は送り直さない。形の誤りは止まっていないときと同じく断る。

### receivers のプラグイン用の口

[ADR-0073](adr/0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md) の状態・様子の口と、[ADR-0091](adr/0091-let-the-owner-wake-a-sleeping-agent.md) の起床の口と、[ADR-0134](adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) の停止の口と、[ADR-0139](adr/0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md) の寝かせる口は、取り込み口と同じ Unix socket にある。共有 token は使わず、取り込み口の socket 上だけで受ける。
読み口は、どのプラグインにも同じ形を返す。receivers の本体は `GET` の口をプラグインに汎用の読み（[`readIntake`](receivers.md#接続の種類)）として渡し、受信上限と形の確かめはそれを読むプラグインが持つ。

| 要求 | 応答と中身 |
| --- | --- |
| `GET /v1/status` | `200`。その時点の [本体の状態](sandbox-api.md#本体の状態) とターンの様子 `activity`（`ReceiverStatus`）。変化を知るには読み直す |
| `GET /v1/status?avatar_photo=1` | `200`。`ReceiverPhotoStatus`。通常の状態に `outfit`・`avatar_revision`・`wardrobe_view` を添える |
| `GET /v1/access/approvals` | `200`。[期限付きの許可の表示用の一覧](access.md#家の窓口での見せ方)。無効なら `items: null`。受信上限は UTF-8 の JSON で 128 KiB。申請・取り下げ・応答の口は設けない |
| `GET /v1/wardrobe/changes` | `200`。下記の `OutfitChangesPage` |
| `GET /v1/wardrobe/catalog?avatar_revision=<rev>` | `200`。指定の版に合う `WardrobeCatalog`。不正な版 ID は `400`、現在の版と異なるか一覧を確定できなければ `409`（`stale-source`） |
| `GET /v1/wardrobe/samples/<sha256>` | `200`。現在の写真用 status の一覧かたんすの一覧が指す見本を `image/webp` で返す。最大 512 KiB。無いか参照されなくなった見本は `404`、不正な SHA-256 は `400` |
| `PUT /v1/heartbeat-notes/<source>` | body は預ける値の JSON。`204` で、その受信元の最新の 1 件として保存する。再送すると有効期限も更新する |
| `DELETE /v1/heartbeat-notes/<source>` | `204`。その受信元の様子を取り下げる。預かっていなくても同じ応答 |
| `PUT /v1/pause` | JSON の `paused`（真偽値）で止めるか再開する。受けたら `204`。止める要求で、寝つく間なら `409`。すでにその状態なら何もせず `204`。正しい JSON でなければ `400`、JSON 以外の Content-Type は `415`（[backend.md の「停止」](backend.md#停止)） |
| `POST /v1/owner-sleep` | オーナーが寝かせる要求。JSON の `{id, wake_at, expires_at}`。`id` は小文字の UUID、両時刻は RFC 3339 の UTC。`expires_at` は `wake_at` 以下。受理済みの ID なら期限や状態を問わず `204`。未受理なら期限切れ、停止中、寝つく間、就寝中は `409`、受理は `204`。不正な JSON・欄・時刻の前後関係は `400`、JSON 以外の Content-Type は `415`。再送と時刻の丸めは [backend の「オーナーが寝かせる」](backend.md#オーナーが寝かせる)を参照 |
| `POST /v1/wake` | 今の眠りを終えたら `204`。JSON の `wake_at` に RFC 3339 の起床予定時刻を指定する。整理中・起床済み・時刻が異なる場合は `409`。正しい JSON の時刻でなければ `400`、JSON 以外の Content-Type は `415` |

- `activity` は本体のターンの開始・終了と呼び出しに対する結果の有無から求める。ターン外は `idle`、ターン中で結果の届いていないツールの呼び出しがあれば `tool`、それ以外のターン中は `thinking`。サブエージェントのターンや、思考・ツールの中身は含めない。runner が終了を報告できなかったときは、次のターンが始まるまで直前の状態が残ることがある。
- `<source>` は出来事の `source` と同じ制限に従う。backend の中の受信元と、不正な名前や JSON は `400` で断る。
- JSON の上限は 1 件につき UTF-8 で 4 KiB。受け取った body と、`JSON.stringify` で書き直した JSON のどちらかが上限を超えれば `413` で断る。
- 同時に最大 16 の受信元から預かる。枠が埋まっていれば新しい受信元の `PUT` を `503` で断る。失敗した要求では以前の値と期限を変えない。
- 成功した最後の `PUT` から 15 秒たったものは載せない。預かりはメモリだけに持ち、backend の再起動で空になる。入れられなかった様子は省き、heartbeat や `wake` の配送は続ける。

#### 確定済みの写真用 status と見本

- 写真用の状態は [backend の確定済みスナップショット](backend.md#いまの服)を一度だけ読み、服と描画入力を組にして返す。`wardrobe_view: null` は今回の一覧を出せなかったことを表す。写真用 status の応答だけ UTF-8 JSON を 25 KiB までとする。backend は上限内で一覧を返せない場合に `wardrobe_view: null` とする。家のプラグインはこの応答に 25 KiB の受信上限を用いる。超過・読み取り失敗は未取得として、通常の status を読み直す。
- たんすの一覧は写真用 status とは別の GET で返す。backend は現在の確定済みスナップショットを読み、`avatar_revision` が同じ場合だけ、全服と全ポーズの名前、全服の見本の参照を返す。過去の版や未確定の入力は返さない。backend は自分の上限（服とポーズの数）に収まる一覧を返し、家の上限では切らない。家のプラグインは、家が受ける 36 KiB を超える応答を読まず、家へ送らない。
- 見本の GET は取り込み口だけで応答する。家のプラグインはバイト列を 512 KiB まで読み、種類と SHA-256 が要求と合うときだけ転送する。

#### 着替えの変更一覧

`GET /v1/wardrobe/changes` は取り込み口だけにあり、`agent` は指定しない。`200` の本文は `src/wardrobe.ts` の `OutfitChangesPage`（`{through, changes, next?}`）。

- `after` も `through` も省くと、現在の確定済みカーソルを `through` に返す（`changes: []`）。`after` を指定すると、`after` の直後から `through` を含む範囲を古い順に返す。`through` を省いたときは要求時点の上限を選ぶ。
- 1 ページは最大 8 件、JSON 全体で 4 KiB 以下。backend は両方の上限に収まるところで区切り、残りがあれば最後に返した変更の位置を `next` に入れる。続きでは `next` を `after` に、元の上限を `through` に渡す。空のページに `next` は付かない。
- カーソルは不透明な URL-safe ASCII（英数字、`-`、`_`、128 文字以下）。不正な引数や `after` なしの `through` は `400`、範囲の変更が 24 時間を過ぎて消えたとき、前の版の backend が出したカーソル、backend が知らない先のカーソルのときは `409`（`outfit-cursor-lost`）。最後の着替えから 24 時間を過ぎても、`after` が今のカーソルと同じなら `changes: []` を返す（消した変更と、変化が無いことを見分ける。[backend.md の「たんすとポーズの案の置き場」](backend.md#たんすとポーズの案の置き場)）。変更は backend が着替えを確定したときに記録したもので（[backend.md の「たんすとポーズの案の置き場」](backend.md#たんすとポーズの案の置き場)）、記憶の履歴からは作らない。
- `OutfitChange` は `{id, occurred_at, outfit: {id, name}}`。ID は小文字の UUID、時刻はミリ秒付き RFC 3339 UTC。確定時から 24 時間は同じ ID・時刻で読める。家のプラグインは 4 KiB の受信上限を使い、超過や不正な応答ではカーソルを進めない。

## `/sources`

- **書くのは backend だけ。** 追記するだけで、書き換えない。git にはしない。
- sandbox は読むだけ。receivers は mount しない。
- 置き場所:
  - 出来事 1 件を JSON の 1 行として、`/sources/<source>/<stream>/<YYYY-MM-DD>.jsonl` に追記する。`stream` が無ければ `/sources/<source>/<YYYY-MM-DD>.jsonl`。
  - 添付は `/sources/<source>/files/<seq>-<ファイルの名前>`。
- 1 行は、下表の欄と `payload` を並べたものである（型は `SourcesLine`）。`request_context` は書かない。

| 欄 | 中身 |
| --- | --- |
| `seq`・`received_at` | backend が付けたもの |
| `occurred_at`・`source`・`stream`・`id`・`summary` | 封筒のもの（`stream` は無ければ省く） |
| `answer_via` | 封筒の値そのまま（無ければ省く。古い記録にも補わない） |
| `attachments` | 添付のパスの一覧（無ければ省く） |
| `payload` | 封筒の `payload` そのまま |

- `occurred_at` は SQLite と `/sources` のどちらにも、受け取った表記のまま保存する。runner への配送時とターンの行を作るときに表記を変える。
- ファイルの日付は、`received_at` を backend の設定の時間帯（[backend.md](backend.md) の `PENELOPE_TIME_ZONE`）で読んだ日である。
- 添付のファイルの名前は、送られた名前の最後の段から、英字・数字・`.`・`_`・`-` のほかを `_` に替え、先頭の `.` を落とし、100 文字までにしたもの。空になれば `file`。1 つの出来事の中で同じ名前が重なれば、拡張子の前に `-2`・`-3`… を付ける。`<seq>-` が前に付くので、出来事をまたいでは重ならない。
- 保存期間は backend の設定。日付のファイルごとに消す。消す仕組みはまだ無い（[backend.md](backend.md) の「状態」）。

### 例: Slack の記録

Slack のプラグインは、起きたことを 1 件ずつ出来事にする。下の表は、その `payload` が持つものである。発言・編集・削除・絵文字・スレッドの返信のどれも、起きた日のファイルに 1 行として足される。今の姿は書き換えずに、行を組み立てて作る。

| 起きたこと | `payload` が持つもの（例） |
| --- | --- |
| 発言 | `type: message`、`ts`、本文、送り手 |
| スレッドの返信 | `type: message`、`ts`、`thread_ts`（スレッドの親の `ts`）、本文 |
| 編集 | `type: message_changed`、元の発言の `ts`、新しい本文 |
| 削除 | `type: message_deleted`、元の発言の `ts` |
| 絵文字 | `type: reaction_added` か `reaction_removed`、付けた発言の `ts`、絵文字の名前 |

`payload` の形そのものは Slack のプラグインが決める（[receivers.md](receivers.md) の「Slack のプラグイン」の「`payload`」、型は `packages/slack` の `src/payload.ts`）。読むための CLI `slackctl`（チャンネルの最近の流れやスレッドを今の姿に組み立てて出す）はプラグインの package が持ち、sandbox の image に入る（同じく「描き方と読み取りの CLI」）。

## ターンに入る形

runner は sandbox 向けの口で出来事を受け取り（[sandbox-api.md](sandbox-api.md)）、一度に渡された分を 1 つの入力にする。入力は `<events>` の行と `</events>` の行で囲み、その間に 1 行 1 件の JSON を置いたものである（natsumi の ADR 0008 と同じ形）。1 行の型は `packages/contract` の `src/turn.ts` の `TurnLine` が正である。

- 行の順は、ひとつずつの出来事を `seq` の順に並べ、その後に `batch` のまとめを置く。
- 中身の文字（本文の改行など）は JSON の文字列の中で escape されるので、1 件が 2 行にまたがることはない。

### ひとつの出来事

| 欄 | 中身 |
| --- | --- |
| `agent` | その出来事を受けるエージェント。省けば `main`。今は `main` だけなので、いつも省く（サブエージェントのための余地） |
| `seq` | backend の順番。A2A の `reply_to_agent` の `in_reply_to` はこれを取る |
| `source`・`stream` | 封筒のもの。`stream` が無ければ省く |
| `delivery` | `now` か `batch` |
| `occurred_at` | 配送時の値が指す瞬間を、runner の時間帯で表す |
| `summary` | 封筒のもの |
| `answer_via` | 封筒にあれば、そのまま載せる |
| `text` | inline の出来事だけ。`payload` の `text`（文字列）。無ければ時刻の表記をそろえた `payload` を JSON にした文字列 |
| `appended` | inline でない出来事だけ。中身を足した場所。`path` と `lines`（`[from, to]`、1 始まり・両端を含む） |
| `attachments` | 添付があるときだけ。1 件は `path`・`mime_type`・`size`（sandbox 向けの口の添付と同じ） |
| `pending` | `heartbeat`・`wake`・`resume` だけ。残っている仕事があるときに載せる |
| `status` | `heartbeat`・`wake`・`resume` だけ。列に入れた時点の [本体の状態](sandbox-api.md#本体の状態) |
| `plugin_notes` | `heartbeat`・`wake`・`resume` だけ。列に入れた時点で預かっていた新しい様子。キーは受信元の `source`、値はその受信元が預けた JSON。空なら欄ごと省く |

- 行の `occurred_at`、JSON にして載せる `payload`、`pending`、`status`、`plugin_notes` の時刻は、runner のプロセスの時間帯（`TZ`。設定の無い sandbox では UTC）で表す（[ADR-0112](adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)）。
- 文字列の全体が RFC 3339 の瞬間である値だけを、同じ瞬間のオフセット付きの表記に直す。秒の端数は入力の桁を保つ。鍵、日付だけの値、変換できない値は変えない。JSON の値をたどれない場合は元の値を載せる。`pending` の並び順は変換前の値で決める。
- `payload` の `text`、`summary`、Slack の描いた文、`appended`、`attachments` は書き換えない。
- inline の出来事は中身（`text`）を持ち、`appended` を持たない。inline でない出来事は `appended` を持ち、`text` を持たない。中身は、エージェントが必要なときに sandbox の shell でそのファイルを読む。
- inline の出来事に付いた画像（`mime_type` が `image/png`・`image/jpeg`・`image/gif`・`image/webp` のもの）は、`attachments` に加えて、画像としてもターンに載せる。runner が `/sources` から読み、Pi の画像の入力として渡す。1 つの入力に 4 枚まで、添付の `size` が runner の設定の大きさ（既定 5 MiB）を超えるものと読めないものは載せず、`attachments` だけにする。
- inline でない出来事の画像は `attachments` だけである。エージェントが Pi の `read` で開く。

`plugin_notes` は外から来た中身であり、本体が採る `status` や `pending` とは混ぜない。列に入れた後でプラグインが更新や取り下げをしても、入れた出来事の内容は変わらない。

### 要求にだけ添える情報

`request_context` は、その入力を見るときだけ必要な、外から来たデータである（[ADR-0131](adr/0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md)）。形は受信元が決める。`IntakeEvent` と `DeliveredEvent` の任意の欄であり、`SourcesLine` や `TurnLine` の欄ではない。

- backend は受理した出来事の `seq` と結び付けてメモリだけに持つ。中身を解釈せず、inline の有無にかかわらず、その出来事を渡すときに同じ欄で返す。取り込みの重複で差し替えない。runner の ack か、出来事が配送対象から外れたときに捨てる。SQLite、`/sources`、ログには書かない。
- 未受領の出来事がたまってもメモリを使い続けないよう、預かるのは 1 件あたり UTF-8 の JSON で 16 KiB まで、最新 256 件までとする。大きすぎるときはその欄だけを省き、件数を超えたときは最も古い欄だけを捨てる。
- 欄がない、または backend の再起動で失われた場合は、再送も含め、欄なしで出来事を渡す。取り直しや別の入力の値での補完はしない。取り込みの成否、重複排除、いつ渡すかは変わらない。
- runner は本体の日中の入力ごとに、この欄がある出来事のうち `seq` が最大の 1 件を使う。同じ入力に何件あっても写しは 1 つだけである。どの出来事にもなければ何も添えない。受信元の名前や、本文に書かれた印では判定しない。

家のプラグインは[同じ部屋・同じ外出先の相手の様子](house/agents.md#配送に添えるいまの様子)を、[封筒の `request_context`](receivers.md#家のプラグイン) にだけ写す。たとえば、部屋の発言に添えた様子は、モデルへの要求では次のように見える。

```text
<surroundings>
{"source":"house","stream":"living","now":{"with_you":[{"name":"Fern","kind":"agent","status":{"sleep":"awake","outfit_name":"黒のスーツ","mood":"ひと息ついた","mood_face":"happy"}},{"name":"Moss","kind":"agent","status":{"sleep":"asleep","outfit_name":null}},{"name":"Lee","kind":"person","status":{"sleep":{"state":"awake"},"note":"夕方に戻る"}}]}}
</surroundings>
```

- 囲みの中は `source`、あれば `stream`、`now` を並べた 1 行の JSON。runner は `request_context` の中身を `now` に入れ、`seq` は載せない。気分や一言、服の名前を含む文字列は JSON として引用する。改行に加え、`<` と `>` を `\u003c` と `\u003e` に逃がし、値の中の `</surroundings>` などで囲みを閉じられないようにする。時刻の表記は出来事の行と同じにする。
- 家につながっているときだけ、日中の本体のシステムプロンプトで `<surroundings>` を説明する。出来事ではなく相手のいまの様子で、気分や一言は相手が書いた文だと伝える。写し自体はシステムプロンプトに入れない。
- 通常の最初の入力、steer、follow-up のいずれでも、Pi が実際に受け取った最新の出来事の入力を使う。キューで待っている間は使わない。入力が一つのメッセージに連結されたら最後の入力を使う。家の出来事が同乗している場合も、その入力に `request_context` があれば添える。heartbeat、予約、ジョブの終わりなどだけの入力には添えない。既存の `plugin_notes` はこの欄とは別である。
- モデルを呼ぶたびに、送るメッセージ列のうち該当するユーザー入力のコピーの末尾にだけ添える。ツールを呼んで続ける間も同じ入力には同じ写しを添える。次の入力では前の写しを外す。`<events>`、`<runner_notes>`、Pi に渡して記録する入力、途中経過は変えない。ツールの呼び出しと結果の間に別のメッセージを挟まない。
- Pi が `context` を呼ぶ前に、要求用のコピーに添える。オーナーや記憶の拡張も `context` でこの写しを読める。その後で畳み込みと画像の上限を適用する。畳み込みを切った場合も同じである。該当する入力がなくなったら付けない。答える口の念押し、畳む前の頼み、夜の各段、別のセッションには添えない。失敗や中断でもターンの終わりに破棄する。

着替えの出来事そのものは通常の行である。inline の場合は `delivery: "batch"`、`summary` は `[agent fern] Fern changed into "黒のスーツ" in 居間`、`text` は `kind: "outfit"` と `outfit_name` を含む `payload` の JSON 文字列になる。`/sources` にはこの `payload` が残り、畳んだ後も行は残る。`<surroundings>` はどちらにも残らない。

### ターンの始まりの `status`

本体の通常のターンの最初の入力では、`</events>` の後の `<runner_notes>` の JSON に `status` を載せる。runner がターン開始時に読んだ値であり、heartbeat または `wake` を列に入れた時点の値と異なることがある。`status` の時刻は出来事の行と同じく runner の時間帯で表す。途中で出来事を渡すときは `<runner_notes>` に `status` を添えない。

`status.mood` は本体が決めた 1 行の文で、まだ決めていなければ `null`。気分に対応する前に列に入れた heartbeat と `wake` の `status` には、この欄がないことがある。

`status.mood_face` は気分の顔（[ADR-0093](adr/0093-add-a-face-to-the-mood.md)）、`status.outfit` はいまの服の `{id, name}`（[ADR-0092](adr/0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)）で、どちらも無ければ `null`。対応する前に列に入れた heartbeat と `wake` の `status` には、この欄がないことがある。

### heartbeat と起きたときの `pending`

`pending`（型は `HeartbeatPending`）は、本体への `heartbeat`・`wake`・`resume` の行だけに載る。種類ごとに `{items, omitted}` を持ち、`items` は最大 5 件、`omitted` は入りきらなかった件数（全件が載れば 0）。空の種類は省き、すべて空なら `pending` も省く。時刻は RFC 3339。

| 種類 | `items` の 1 件 |
| --- | --- |
| `a2a_tasks` | `sender`、`state`（`working`・`input-required`）、`task_id`、`since`（送り手の最後のメッセージの時刻）、その出来事の `seq`（`reply_to_agent` の `in_reply_to` に使える）と `summary`（省略記号を含めて最大 200 字）。`since` が古い順、同時なら `seq` 順 |
| `failures` | `kind`、`at`（backend が失敗を知った時刻）。`kind: "turn"` は `reason`（あれば記録の 1 行を最大 200 字）、`kind: "job"` は `command`（活動の記録にあるコマンドの頭の 1 行目）と `exit_code`（あれば）。`at` が新しい順 |
| `jobs` | `job`（道具で使う名前）、`started_at`、`command`（先頭行の先頭 200 字まで）。`started_at` が古い順、同時なら `job` 順 |
| `subagents` | `name`、`purpose`、`state`（`running`・`waiting`）、`since`（その状態になった時刻）。`since` が古い順、同時なら `name` 順 |

`a2a_tasks` と `failures` は backend が heartbeat・`wake`・`resume` を列に入れるときに採る。`jobs` と `subagents` は runner が本体への行を組み立てるときに採り、backend から来た分に足す。採れない種類は省く。時刻を持たない旧い `waiting` の記録は、状態が変わった時刻の代わりに `agent.json` の最終更新時刻を `since` に載せる。最終更新時刻も読めなければ、そのサブエージェントは一覧に載せない。

### `batch` のまとめ

一度に渡された `batch` の出来事（inline でないもの）は、受信元と `stream` ごとに 1 行にまとめる。ただし `answer_via` がある出来事は `seq` と答える口が対応するよう個別の行にする。配送の待ち方は変えない。

| 欄 | 中身 |
| --- | --- |
| `agent` | ひとつの出来事と同じ |
| `kind` | `batch`。ひとつの出来事の行は `kind` を持たない |
| `source`・`stream` | まとめた出来事のもの。`stream` が無ければ省く |
| `count` | まとめた件数 |
| `seqs` | まとめた出来事の `seq` の一覧（順に） |
| `summary` | まとめた出来事の `summary` を `seq` の順に改行でつないだもの |
| `appended` | 足された場所の一覧。ファイルごとに、接する行の範囲を 1 つにつないで並べる。1 件はひとつの出来事の `appended` と同じ形 |

- まとめた出来事の添付は、行には載せない。`/sources` の行の `attachments` にある。
- Slack の描き方で描く受信元のまとめは、さらに `text` を持つ（下の「Slack の出来事」）。ほかの受信元のまとめは `text` を持たない。

### Slack の出来事

Slack のプラグインの出来事は、runner が `packages/slack` の描き方で文にして載せる（[ADR-0029](adr/0029-slack-events-inline-drawn-as-channels-and-threads.md)）。一度に渡された分は、前に渡してから Slack で起きた変化である。描いた文の形は [receivers.md](receivers.md) の「描き方と読み取りの CLI」にある。

| runner の設定 | 既定 | 中身 |
| --- | --- | --- |
| `PENELOPE_SLACK_SOURCES` | なし | Slack の描き方で描く受信元（`,` で区切る）。有効化の `source` の名前を書く。無ければ何も描かない |
| `PENELOPE_SLACK_MAX_CHARS` | `6000` | 1 つの入力に載せる、描いた文の字数の上限。その入力の Slack の行の `text` を合わせた数 |

- 描くのは、その受信元の **inline の出来事だけ**である。backend の `PENELOPE_INLINE_SOURCES`（[backend.md](backend.md)）に無ければ、ほかの受信元と同じ形（要約と場所）で入る。
- `now` の出来事は、ひとつの出来事の行のままで、`text` が描いた文になる。変化の前の発言を 3 件まで、`(earlier)` の付いた 1 行で添える（スレッドの返信なら、同じスレッドの前の返信）。`appended` は持たず、`attachments` は持つ。
- `batch` の出来事は、`answer_via` があるものを除き、受信元と `stream` ごとに 1 行のまとめになり、`text` に描いた文を持つ。前の発言は添えない（返信の親とリアクションの付いた発言だけを `(earlier)` で添える）。`count`・`seqs`・`summary`・`appended` は、省いた分も含めて、まとめた出来事すべてのものである。
- 同じ入力に `now` と `batch` が来たら、行はそれぞれの形で並ぶ。`batch` で描いた発言が、`now` の行に `(earlier)` で重ねて出ることがある。
- 描くために、runner は変化の `stream` の `/sources` のファイルを、いちばん早い変化を受けた日（UTC）の前の日のものから読む。それより前の親やリアクションの付いた発言は `(not read)` と描く。
- 時刻は runner の時間帯（`TZ`、無ければ UTC）で描く。
- 量の上限を超えたら、上限を行に分ける。上限を行の数で等分した字数に収まる行はそのまま、残りの字数を長い行で分ける。行の中では古い変化から省き、`(<数> earlier changes left out; slackctl history <stream>)` を添える（`source` が `slack` でなければ `--source <source>` が入る）。1 つの変化だけでも収まらないときは、終わりを切って `…` にする。
- 描けないとき（`payload` が描き方の知らない形、`stream` が無い、`/sources` のその `stream` の場所が読めない）は、その出来事を、ふつうの inline の出来事の行（`payload` の `text`、無ければ JSON）にする。`batch` でもまとめずに 1 件 1 行になる。runner のログに `slack: event <seq> of <source>/<stream> is not drawn: <理由>` を書く（本文は書かない）。描く途中で失敗したときは、その入力の描く出来事をどれも描かずに入れる（個別の出来事はふつうの inline の行で、`answer_via` があれば残す。まとめは `text` なし）。ログには `seq` の一覧と理由を書く。
- 添付の画像は、ほかの inline の出来事と同じく、画像としても載る（上の「ひとつの出来事」。`batch` の出来事の画像も、1 つの入力に 4 枚までのうちに入る）。

### 送信を試みなかった場合の念押し

本体の日中の出来事のターンで、`answer_via` のある出来事が実際に入り（steer・follow-up を含む）、処理が正常に終わって最後のアシスタントメッセージに文があり、どの口も試みていなければ、runner は同じターンの続きとして一度だけ知らせる。知らせは、対象の `seq` と `source`、それらの答える口で送信の試みが見当たらないこと、続きで送るかそのまま終えるかを選べることだけを伝える。ターンの地の文が誰にも届かなかったとは言わない。同じターンに `console` の出来事があれば、地の文はコンソールへの答えとして読まれるためである（[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)）。文面は受信元によらず同じにする。畳む前の聞き取りとは別で、停止中や夜の各段、サブエージェントには入れない。道具名の一致、または `bash`・`job_start` に指定のコマンドの先頭が現れたこと（パイプの後ろも含む）を試みとして扱う。成否と宛先は調べない。

続きは新しい出来事ではなく、通常の道具を使って送るか、そのまま終えるかをエージェントが選ぶ。runner は、ターンの終了・記憶のコミット・ack より前にこの続きまで処理し、その間に届いた出来事は次のターンに回す。runner のログには対象の `seq` と `source`、続きで送信を試みたか、道具の呼び出し回数、終わり方を 1 行に残す。本文や引数は残さない。

### 畳む前の頼み

本体の日中のターンが正常に終わり、畳み込みが有効で、runner が停止中でなければ、ツールを 1 つ以上呼び、地の文を書かなかったターンにだけ畳む前の頼みを送る。受信元は問わない（[ADR-0071](adr/0071-skip-the-fold-request-after-turns-without-tools.md)）。実行前に断られた呼び出しも数える。答える口の念押しを送ったターンには、畳む前の頼みを重ねない。

### 畳んだ後

- 終わったターンを畳むとき（[ADR-0015](adr/0015-fold-ended-turns-before-they-are-sent.md)）も、出来事の入力はそのまま残る。畳んだ後のターンにも、同じ `<events>` の形で出来事がある。ただし、接続先に[画像の上限](sandbox-api.md#モデル要求の画像の上限)があれば、送る要求で古い画像を省く。
- Slack の描いた文も出来事の入力の一部なので、畳んだ後に残る。`slackctl` の出力は残らず、対応するツール結果には定型文が入る。[終わったターンの畳み込み](sandbox-api.md#終わったターンの畳み込み)を参照。

### いつ渡すか

- **いつ渡すかは backend が決め、渡す時が来た出来事だけを sandbox 向けの口で返す**（[sandbox-api.md](sandbox-api.md) の「出来事を取る」）。runner は時を数えない。
- 寝つく間と寝ている間、backend は未完了の切り替えのうち最も古い制御イベントだけを渡す。`now`、`batch`、`carry` は列と `/sources` に保存し、`wake` とともに渡せるようにする。
- 日中のターンの途中で runner が眠りの制御イベントを受け取ったら、実行中の応答、道具、その結果を受けた続きは中断しない。Pi が次の応答のためにまだ取り出していない steer と follow-up は、作りかけも含めてそのターンには渡さない。ack せず、起きてから再配送で受け取る。まだターンを始めずに待っている出来事は、制御イベントより前の分を切り替えの前にまとめて 1 ターンにする（[ADR-0147](adr/0147-drain-waiting-inputs-together-and-defer-them-on-sleep.md)）。
- 起きているときは、backend は `now` をすぐに渡す。runner は、ターンの最中なら steer、待っていれば新しいターンにする。別々の poll で届いた steer も、応答と道具が済んだときに待っている分をすべて次のモデル呼び出しに入れる。
- `batch`: backend は受信元と `stream` をまたいで、待っている `batch` の出来事を一つのバッチにまとめる。起きていれば、「最後の受信から QUIET」と「最初の受信から MAX」の早いほうで待ちを終え、まとめて渡す。
  - QUIET と MAX の既定はそれぞれ 5 分と 30 分。[揺らぎ](backend.md#一括配送の待ち時間)を使う場合（未実装）、エージェントごと、バッチごとにそれぞれ独立に一度だけ秒数を選ぶ。新しい `batch` が加わると QUIET の起点だけが動く。再ポーリングでも、同じ設定での再起動でも選び直さない。
  - `now` の出来事を初めて渡すときは、待ちの途中でもバッチ全体を解放し、`now` と一緒に `seq` の順で渡す。たとえば Slack の流れ（`seq` 10、`batch`）の後に自分へのメンション（`seq` 11、`now`）が来たら、10 と 11 を 1 回の poll で返す。ターンが、そこに至る流れと一緒にメンションを見られるようにするためである。ack が無くてもう一度渡す `now` の出来事は、`batch` を連れていかない。
  - 起床時も期限を待たずにバッチを解放する。1 回の poll に収まらなかった分や ack が無くて再送する分は、次のバッチの期限を待たない。解放後に受けた最初の `batch` から次のバッチを始める。
- `carry` は `batch` の待ち時間を始めたり延ばしたりせず、単独ではポーリングに返さない。期限が来た通常の `batch` や新しい `now` を返す回で、通常分を先に選び、空き枠だけに `carry` を受理順で足す。渡すときは `batch` として通常分と同じ並び順で返す。制御イベントだけの回や、受領確認がない通常分の再送だけの回には足さない。引き渡し済みで未 ack の `carry` は、`seq > after` または最後の引き渡しから `redeliverMs` 以上たった場合にだけ、新しい通常の入力に同乗して再送する。`carry` 単独では待ちや heartbeat の判断に含めない。
- 起きていて heartbeat が有効なら、ほかに入力がなくても heartbeat が通常の `now` として同乗分を運ぶ。寝ている間は起こさず、`wake` またはその後の通常の入力に同乗する。
- 各 backend で、runner に一度も渡していない `carry` は取り込み後に最大 50 件とする。超えたら受理順で最も古い未引き渡し分をターンの対象から外す。記録と重複排除用の ID は残す。通常分やすでに引き渡した分はこの上限で削らない。SQLite の `events.delivery` の制約を広げるときは、`sleeps` から `events.seq` への外部キーと既存の参照を保つ。
- runner は、一度に渡された `batch` の出来事を 1 つの入力にまとめる。ターンの最中に `batch` だけが渡されたときは steer にせず、そのターンの後に follow-up で入れる。`now` の出来事と一緒に渡されたときは、`now` と同じ 1 つの入力にして steer で入れる。follow-up は、道具も steer も続かなくなったとき、待っている分をすべて 1 回のモデル呼び出しに入れる。
