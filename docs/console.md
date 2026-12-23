# コンソールの仕様

オーナーが backend のコンテナの中で動かすコンソール（`penelope-console`）と、コンソールと backend をつなぐ Unix socket の上の口を決める。
方針は [ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) にある。
型は `packages/contract` の `src/console.ts` が正である（コンソールを作る作業単位が置く）。家の名前は使わない（[ADR-0108](adr/0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 3（backend は家を知らない））。
コンソールの出来事の封筒は [events.md の「コンソールの出来事」](events.md#コンソールの出来事)、runner が送る書きかけは [sandbox-api.md の「書きかけ」](sandbox-api.md#書きかけ) にある。

「未決」と書いた点は、実装の作業単位が決めて、この文書を直す。

## 有効にする

コンソールは配置ごとに有効にする。既定は無効である。配置は次の 2 つを一緒に設定する。

| どこ | 設定 | 中身 |
| --- | --- | --- |
| backend | `PENELOPE_CONSOLE_SOCKET` | コンソールの口の Unix socket の場所。見本は `/run/penelope/console/backend.sock`。無ければ socket を作らず、コンソールは無い（[backend.md の「設定」](backend.md#設定)） |
| sandbox（runner） | `PENELOPE_CONSOLE` | `1` で、runner がコンソールのあることを知る。システムプロンプトにコンソールの出来事の説明を足し、書きかけを送る。無いか `1` 以外なら、どちらもしない |

- socket の置き場所は、backend のコンテナだけが mount する emptyDir である（[pod.md の「volume」](pod.md#volume)）。ほかのコンテナに mount しない。
- 片方だけを設定した配置も起動する。backend だけなら、コンソールで話せるが、書きかけは流れず、システムプロンプトはコンソールの出来事を説明しない。runner だけなら、runner は書きかけを送り、backend は受けて捨てる。

## 起動

オーナーは次のコマンドでコンソールを動かす。

```sh
kubectl exec -it <Pod> -c backend -- penelope-console
```

- コンソールは backend のコンテナの環境から `PENELOPE_CONSOLE_SOCKET` を読む。`kubectl exec` で動かしたプロセスは、コンテナの環境変数を受け継ぐ。
- `PENELOPE_CONSOLE_SOCKET` が無ければ、標準エラーに `the console is not enabled in this deployment` と書いて、終了コード 2 で終わる。
- 標準入力が端末でなければ（`-it` を付けていない）、そのことを標準エラーに書いて、終了コード 2 で終わる。
- 起動のときに socket につながらなければ、つながらない理由を標準エラーに書いて、終了コード 1 で終わる。
- つないだ後で接続が切れたら、1 秒から倍にして 30 秒まで間を空けてつなぎ直す。つなぎ直している間は、画面にそのことを示す。オーナーが終えるまで終わらない。
- オーナーであることは、backend のコンテナで `exec` できることで決まる（Kubernetes の RBAC の `pods/exec`）。コンソールと socket は認証をしない。

## socket の上の口

- Unix socket の上の HTTP/1.1。body は JSON で、失敗の応答の body は `{error}`。
- backend は socket を自分の UID だけが読み書きできる mode（`0600`）で作る。socket を作れなければ、backend は起動しない。
- TCP では待ち受けない。

| 口 | 中身 |
| --- | --- |
| `GET /v1/console/stream` | 様子と、本体とサブエージェントのターンの流れ（SSE） |
| `POST /v1/console/messages` | 本体に話しかける |
| `POST /v1/console/wake` | 寝ている本体を起こす |

### 流れ

`GET /v1/console/stream` は `text/event-stream` で、最初に `snapshot` を 1 つ送り、その後に変化を送る。つなぎ直すときは、新しい接続でまた `snapshot` から受ける。`Last-Event-ID` は使わない。

| `event` | `data` |
| --- | --- |
| `snapshot` | 接続の最初に 1 回。`ConsoleSnapshot`（下の表） |
| `activity` | 記録に残したブロック 1 つ。`RecordActivity`（[ui-api.md の「ターンの流れ（SSE）」](ui-api.md#ターンの流れsse) と同じ形）。記録に残した順 |
| `partial` | 書きかけ。`ConsolePartial`（下の「書きかけ」） |
| `message` | コンソールの出来事を受け付けたこと。`{seq, text, at, held}`。どのコンソールから打ったものも、つないでいるすべてのコンソールに送る |
| `status` | 本体の状態。[`AgentStatus`](sandbox-api.md#本体の状態)。変わったとき（ターンの始まりと終わり、眠りと起床、停止と再開、気分）と、少なくとも 60 秒ごと |
| `agents` | 閉じていないサブエージェントの一覧。[`SubAgentsResponse` の `agents`](ui-api.md#今の様子) と同じ形。サブエージェントを起こしたときと閉じたとき |

- 15 秒ごとに、中身の無いコメントの行（`:`）を送る。
- backend は、1 つの接続に送る順を、自分が処理した順にする。`snapshot` は 1 つの読み取りの時点で組み、その後の変化をすべて続けて送る。

`ConsoleSnapshot` は次の欄を持つ。

| 欄 | 中身 |
| --- | --- |
| `status` | `AgentStatus` |
| `agents` | 閉じていないサブエージェントの一覧 |
| `live` | 進行中のターンのブロック。`GET /api/record/live` の `activities` と同じ形 |
| `partials` | いま閉じていないブロックの書きかけ。1 件は `ConsolePartial` で、`text` はそのブロックの初めからの全文 |
| `recent` | 本体と閉じていないサブエージェントの、それぞれ直近 3 件（`CONSOLE_RECENT_TURNS`）の終わったターン。1 件は `{agent, turn, flow}`。`turn` は活動の記録の一覧の `turn` の行、`flow` は `RecordFlowItem` の並び（[ui-api.md の「1 件」](ui-api.md#1-件)と同じ形。ツールの結果は大きさだけ）。古い順 |

- `recent` の `turn` の `triggers` に、そのターンに渡したコンソールの出来事の `summary` が入る。全文は `/sources/console/` にある。

### 書きかけ

`ConsolePartial` は `{agent, turn_id, block, kind, text}` である。`agent`・`turn_id`・`block`・`kind` は runner が送った書きかけのもの（[sandbox-api.md の「書きかけ」](sandbox-api.md#書きかけ)）。`partial` の `text` は、前に送った分の後に足された文字列である。

- コンソールは、同じ `agent`・`turn_id`・`block` の `partial` の `text` を順につなぐ。
- 同じ `turn_id` と `block` を持つ `thinking` か `message` の `activity` が来たら、書きかけをそれで置き換える。同じエージェントの `turn_end` の `activity` が来たら、そのターンの残った書きかけを消す。
- backend は、閉じたと知っているブロックと、終わったターンの書きかけを、送らずに捨てる。runner の書きかけと途中経過は別の要求で届くので、閉じた後に書きかけが届くことがある。
- backend は、閉じていないブロックの書きかけを、エージェントごとにメモリにだけ持つ。ブロックが閉じたとき、ターンが終わったとき、同じエージェントの次のターンが始まったときに捨てる。SQLite と `/sources` には書かない。backend が再起動すると消える。
- 1 つの接続の送り待ちが 4 MiB を超えたら、backend はその接続を切る。`snapshot` はこの量に数えない。コンソールはつなぎ直して、`snapshot` から描き直す。backend は遅い接続のために書きかけを溜めない。

### 話しかける

`POST /v1/console/messages` の body は `{text}`（`ConsoleMessageRequest`、`Content-Type: application/json`）。

- `text` は文字列。前後の空白を除いて保存する。除いた後が空、Unicode コードポイントで 20,000（`CONSOLE_TEXT_MAX`）を超える、NUL を含む、のどれかなら `400`（`invalid-request`）。
- 受け付けたら、backend が `console` の出来事を 1 件入れ（[events.md の「コンソールの出来事」](events.md#コンソールの出来事)）、`202` と `{seq, held}`（`ConsoleMessageResponse`）を返す。`seq` はその出来事の `seq`。`held` は、受け付けたときに本体が起きていなかった（寝つく間か寝ている間）なら `true` で、出来事は起きたときに渡る。
- 本体が[止まっている](backend.md#停止)なら、出来事を入れずに `409`（`paused`）を返す。待ち行列にも `/sources` にも入れない。
- `/sources` に書けなければ、何も入れずに `503`（`sources-unavailable`）を返す。
- JSON 以外の Content-Type は `415`。body の上限は 1 MiB で、超えれば `413`。

### 起こす

`POST /v1/console/wake` の body は `{wake_at}`。UI 向けの API の [`POST /api/wake`](ui-api.md#今の様子) と同じ backend の操作で、同じ条件で受けて断る。

- 起こしたら `200` と起床直後の `AgentStatus`。
- `asleep` でない、`wake_at` が今の起床予定と違う、本体が止まっているときは `409`。本文が正しい JSON でないか `wake_at` が無いか不正なら `400`。JSON 以外の Content-Type は `415`。

## 画面

画面は `@earendil-works/pi-tui` で作る。版は runner の `@earendil-works/pi-coding-agent` と同じにする。

- 見出しに、エージェントの名前、眠りの状態と起きる予定、止まっているなら止めた時刻、気分を出す。時刻は backend のコンテナの時間帯（`TZ`）で描く。
- 本体と閉じていないサブエージェントを並べ、1 つを選んで見る。選んだエージェントの直近のターンと進行中のターンを、ブロックの順に描く。思考は地の文と見分けられるように描く。ツールの呼び出しは名前と引数を短く、結果は先頭の数行と大きさを描く。
- ターンのきっかけにコンソールの出来事があれば、その文を描く。`message` で受けたものは全文、`recent` のものは `summary` である。
- 入力欄は本体を選んでいるときだけ使える。サブエージェントを選んでいる間は、話しかけられないことを示す。
- 送った言葉が `held` なら、起きたときに渡ることと起きる予定を示す。`409`（`paused`）なら、止まっていることを示し、打った文を入力欄に残す。
- `/wake` は、見出しに出している起きる予定を `wake_at` にして `POST /v1/console/wake` を呼ぶ。寝ていないとき、寝つく間（記憶を整理しているとき）、止まっているときは、呼ばずに理由を示す。
- `/quit` で終わる。

未決:

- キー、色、エージェントの切り替え方、ツールの結果を何行描くか。
