# コンソールの仕様

オーナーが backend のコンテナの中で動かすコンソール（`penelope-console`）と、コンソールと backend をつなぐ Unix socket の上の口を決める。
方針は [ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) にある。
型は `packages/contract` の `src/console.ts` が正である。家の名前は使わない（[ADR-0108](adr/0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 3（backend は家を知らない））。
コンソールの出来事の封筒は [events.md の「コンソールの出来事」](events.md#コンソールの出来事)、runner が送る書きかけは [sandbox-api.md の「書きかけ」](sandbox-api.md#書きかけ) にある。

## 有効にする

コンソールは配置ごとに有効にする。既定は無効である。配置が指定するのは backend の `PENELOPE_CONSOLE_SOCKET` の 1 つだけである（[backend.md の「設定」](backend.md#設定)）。

- `PENELOPE_CONSOLE_SOCKET` はコンソールの口の Unix socket の場所である。見本は `/run/penelope/console/backend.sock`。無ければ backend は socket を作らず、コンソールは無い。
- socket の置き場所は、backend のコンテナだけが mount する emptyDir である（[pod.md の「volume」](pod.md#volume)）。ほかのコンテナに mount しない。
- runner は自分の設定を持たない。起動のときに sandbox 向けの口の [`GET /v1/console`](sandbox-api.md#コンソールの有無) で有無を尋ね、答えを得るまで本体の日中のセッションを開かない。backend と runner で有無が食い違う配置は作れない。
- backend は、コンソールの socket を sandbox 向けの口より先に開く。runner が有無を尋ねられるようになった時点で、コンソールの待ち受けの成否は決まっている。
- 有効から無効に変えるときは、受け付けたコンソールの言葉がすべて済んでから設定を外す。寝ている間に取っておいたもの（`held`）と、渡してまだ ack されていないものが残っていれば、本体が起きて済ませるのを待つ。残したまま外すと、コンソールの出来事の説明を持たない本体にその言葉が渡る。
- 前の版で receivers の受信元に `console` の名前を付けていた配置は、[receivers.md の「プラグインの有効化」](receivers.md#プラグインの有効化)の手順で名前を変える。backend に保存済みの `source: console` の行が残っている間は、コンソールを有効にしない。有効にすると、まだ ack されていない行はオーナーの言葉として本体に渡る。ack 済みの行も、`snapshot` の `messages` に混ざる。backend は出来事の行を消さないので、行を消す手順は配置が持つ。

## 起動

オーナーは次のコマンドでコンソールを動かす。

```sh
kubectl exec -it <Pod> -c backend -- penelope-console
```

- コンソールは backend のコンテナの環境から `PENELOPE_CONSOLE_SOCKET` を読む。`kubectl exec` で動かしたプロセスは、コンテナの環境変数を受け継ぐ。
- `PENELOPE_CONSOLE_SOCKET` が無ければ、標準エラーに `the console is not enabled in this deployment` と書いて、終了コード 2 で終わる。
- 標準入力が端末でなければ（`-it` を付けていない）、そのことを標準エラーに書いて、終了コード 2 で終わる。
- 起動のときに socket につながらなければ、つながらない理由を標準エラーに書いて、終了コード 1 で終わる。
- backend が動いたまま接続が切れたとき（遅い接続を backend が切ったときなど）は、1 秒から倍にして 30 秒まで間を空けてつなぎ直す。つなぎ直している間は、画面にそのことを示す。
- backend のプロセスが終わると、backend のコンテナが再起動し、同じコンテナの中で動くコンソールも終わる。オーナーは `kubectl exec` をやり直す。
- オーナーであることは、backend のコンテナで `exec` できることで決まる（Kubernetes の RBAC の `pods/exec`）。コンソールと socket は認証をしない。

## socket の上の口

- Unix socket の上の HTTP/1.1。body は JSON で、失敗の応答の body は `{error}`。
- backend は socket を自分の UID だけが読み書きできる mode（`0600`）で作る。取り込み口と sandbox 向けの口の socket（ほかのコンテナと共有するので誰でも書ける mode）とは別にする。socket を作れなければ、backend は起動しない。
- TCP では待ち受けない。

| 口 | 中身 |
| --- | --- |
| `GET /v1/console/stream` | 様子と、本体とサブエージェントのターンの流れ（SSE） |
| `POST /v1/console/messages` | 本体に話しかける |
| `POST /v1/console/wake` | 寝ている本体を起こす |
| `GET /v1/console/settings`・`PUT /v1/console/settings` | 日中のモデルと思考の深さを読む・保存する |
| `/v1/console/access/requests` とその下 | `penelope-access` が使う、期限付きの許可の口（[access.md](access.md#コンソールの-socket-の上の口)） |

### 流れ

`GET /v1/console/stream` は `text/event-stream` で、最初に `snapshot` を 1 つ送り、その後に変化を送る。つなぎ直すときは、新しい接続でまた `snapshot` から受ける。`Last-Event-ID` は使わない。

| `event` | `data` |
| --- | --- |
| `snapshot` | 接続の最初に 1 回。`ConsoleSnapshot`（下の表） |
| `approvals` | 申請の一覧が変わったこと。`{items}` で `snapshot` の `approvals` を置き換える |
| `activity` | 記録に残したブロック 1 つ。`RecordActivity`（[ui-api.md の「ターンの流れ（SSE）」](ui-api.md#ターンの流れsse) と同じ形。ツールの結果の本文を含む）。記録に残した順 |
| `partial` | 書きかけ。`ConsolePartial`（下の「書きかけ」） |
| `partial_discard` | backend がブロックの書きかけを欠けたものとして捨てたこと。`{agent, turn_id, block}`（下の「書きかけ」） |
| `message` | コンソールの出来事を受け付けたこと。`ConsoleMessage`（下の「打った言葉とターン」）で、`turn_id` は `null`。どのコンソールから打ったものも、つないでいるすべてのコンソールに送る |
| `turn_closed` | runner がターンの終わりの口（[sandbox-api.md の「ターンの終わり」](sandbox-api.md#ターンの終わり)）を呼んだこと。`{agent, turn_id, console_seqs}`。`console_seqs` は、そのターンに渡した出来事のうち `console` の出来事の `seq` の並び（無ければ空） |
| `status` | 本体の状態。[`AgentStatus`](sandbox-api.md#本体の状態)。変わったとき（ターンの始まりと終わり、眠りと起床、停止と再開、気分）と、少なくとも 60 秒ごと |
| `agents` | 閉じていないサブエージェントの一覧。[`SubAgentsResponse` の `agents`](ui-api.md#今の様子) と同じ形。サブエージェントを起こしたときと閉じたとき |

- 15 秒ごとに、中身の無いコメントの行（`:`）を送る。
- backend は、1 つの接続に送る順を、自分が処理した順にする。`snapshot` は 1 つの読み取りの時点で組み、その後の変化をすべて続けて送る。

`ConsoleSnapshot` は次の欄を持つ。

| 欄 | 中身 |
| --- | --- |
| `name` | エージェントの名前。backend が決めた名前で、`GET /api/agent` の `name` と同じ（[backend.md](backend.md) の `PENELOPE_AGENT_NAME`、無ければアバターの名前） |
| `status` | `AgentStatus` |
| `agents` | 閉じていないサブエージェントの一覧 |
| `approvals` | [期限付きの許可の申請](access.md#コンソールでの見せ方)。`ConsoleApproval` の並びで、無効なら `null` |
| `live` | 進行中のターンのブロック。`GET /api/record/live` の `activities` と同じ形で、ツールの結果の本文を含む |
| `partials` | いま閉じていないブロックの書きかけ。1 件は `ConsolePartial` で、`text` はそのブロックの初めからの全文、`n` はそこまでに受けた最後の連番 |
| `recent` | 本体と閉じていないサブエージェントの、それぞれ直近 3 件（`CONSOLE_RECENT_TURNS`）の終わったターン。1 件は `{agent, turn, flow}`。`turn` は活動の記録の一覧の `turn` の行、`flow` は `RecordFlowItem` の並び（[ui-api.md の「1 件」](ui-api.md#1-件)と同じ形。ツールの結果は行数とバイト数だけで、本文を持たない）。古い順 |
| `messages` | 直近 20 件（`CONSOLE_RECENT_MESSAGES`）のコンソールの出来事。`ConsoleMessage` の並びで、古い順 |

### 打った言葉とターン

`ConsoleMessage` は `{seq, text, at, turn_id}` である。`seq` はコンソールの出来事の `seq`、`text` は保存した本文、`at` は受け付けた時刻（RFC 3339）、`turn_id` はそれを渡したターンの ID か `null` である。

- 受け付けた時点では、どのターンに渡るか分からない。寝ている間は起きるまで渡らず、ターンの途中なら steer で入り、念押しの続きの間なら次のターンに回る。`message` の `turn_id` はいつも `null` である。
- runner がターンの終わりの口でそのターンに渡した `seq` を知らせたら、backend は `turn_closed` を送る。`console_seqs` は、活動の記録のきっかけの上限で切る前の、受けた `seqs` 全部から引く。コンソールは `console_seqs` に入った言葉をそのターンに結び付ける。
- 失敗したターンの言葉が渡し直されるなどで、同じ `seq` が複数のターンの `turn_closed` に入ったら、コンソールは最後に受けた結び付きを採る。`snapshot` の `messages` の `turn_id` も、その `seq` をきっかけに持つターンのうち最後に始まったものにする。
- `snapshot` の `messages` の `turn_id` は、活動の記録のターンのきっかけから引く。きっかけは 1 ターン 20 件までなので、それを超えて省かれた言葉や、まだ終わっていないターンに渡った言葉は `null` になる。
- コンソールは、`turn_id` が `null` の言葉を、受け付けた時刻の位置に独立した発言として描く。`turn_id` があれば、そのターンの先頭にきっかけとして描く。直近 3 件より前など、画面に無いターンに結び付いた言葉も、直近 20 件に入るうちは受け付けた時刻の位置にターン ID 付きで描く。

### 書きかけ

`ConsolePartial` は `{agent, turn_id, block, n, kind, text}` である。`agent`・`turn_id`・`block`・`n`・`kind` は runner が送った書きかけのもの（[sandbox-api.md の「書きかけ」](sandbox-api.md#書きかけ)）。`n` はブロックの中の連番で 0 から始まる。`partial` の `text` は、連番 `n` で足された文字列である。

- backend は、同じブロックの書きかけを連番の順に受けたときだけ、つないで持ち、配る。最初に受けたものの `n` が 0 でないか、連番が飛んだら、そのブロックを欠けたものとし、持っている分を捨て、それ以後の書きかけも配らない。
- backend は、ブロックを初めて欠けたものとした時点（連番の欠け、下の上限の超過）で、つないでいるすべてのコンソールに `partial_discard` を 1 回送る。コンソールは、そのブロックの描いていた書きかけを消し、閉じた `activity` が来るまで描かない。途中の送信が失敗したまま後の番号が届かない欠け方では、コンソールは自分では欠けに気づけないためである。
- コンソールも、`snapshot` の `partials` の `n` か直前の `partial` の `n` に続く連番だけをつなぐ。続かなければ、そのブロックの書きかけを消し、閉じるまで描かない。
- 同じ `turn_id` と `block` を持つ `thinking` か `message` の `activity` が来たら、書きかけをそれで置き換える。
- 次のどれかを受けたら、backend とコンソールはそのターンの書きかけを捨てる。同じターンの `turn_end` の `activity`、同じターンの `turn_closed`、同じエージェントの次のターンの `turn_start` の `activity`。サブエージェントが閉じたとき（`agents` から消えたとき）は、そのサブエージェントの書きかけを捨てる。
- backend は、閉じたと知っているブロックと、終わったターンの書きかけを、送らずに捨てる。runner の書きかけと途中経過は別の要求で届くので、閉じた後に書きかけが届くことがある。
- backend が持つのは、本体と閉じていないサブエージェントの、`turn_start` を受けて終わりをまだ受けていないターンの書きかけだけである。それ以外の `agent` や `turn_id` の書きかけは捨てる。1 つのブロックは 256 KiB、1 つのエージェントの書きかけは合わせて 1 MiB までとし、超えたブロックは欠けたものとして扱う。SQLite と `/sources` には書かない。backend が再起動すると消える。
- 1 つの接続の送り待ちが 4 MiB を超えたら、backend はその接続を切る。`snapshot` はこの量に数えない。コンソールはつなぎ直して、`snapshot` から描き直す。backend は遅い接続のために書きかけを溜めない。

### 話しかける

`POST /v1/console/messages` の body は `{text}`（`ConsoleMessageRequest`、`Content-Type: application/json`）。

- `text` は文字列。前後の空白を除いて保存する。除いた後が空、Unicode コードポイントで 20,000（`CONSOLE_TEXT_MAX`）を超える、NUL を含む、のどれかなら `400`（`invalid-request`）。
- 受け付けたら、backend が `console` の出来事を 1 件入れ（[events.md の「コンソールの出来事」](events.md#コンソールの出来事)）、`202` と `{seq, held}`（`ConsoleMessageResponse`）を返す。`seq` はその出来事の `seq`。`held` は、受け付けたときに本体が起きていなかった（寝つく間か寝ている間）なら `true` で、出来事は起きたときに渡る。ただし起きる前にオーナーが本体を止めれば、ほかの出来事と同じく閉じられ、再開しても渡らない（[backend.md の「停止」](backend.md#停止)）。
- 本体が[止まっている](backend.md#停止)なら、出来事を入れずに `409`（`paused`）を返す。待ち行列にも `/sources` にも入れない。
- `/sources` に書けなければ、何も入れずに `503`（`sources-unavailable`）を返す。
- JSON 以外の Content-Type は `415`。body の上限は 1 MiB で、超えれば `413`。
- 要求には冪等の鍵が無い。応答を受ける前に接続が切れたら、コンソールは受け付けられたか分からないことを示し、自動では送り直さない。打った文は入力欄に残す。送り直すかはオーナーが `message` と `snapshot` の `messages` を見て決める。

### 起こす

`POST /v1/console/wake` の body は `{wake_at}`。UI 向けの API の [`POST /api/wake`](ui-api.md#今の様子) と同じ backend の操作で、同じ条件で受けて断る。

- 起こしたら `200` と起床直後の `AgentStatus`。
- `asleep` でない、`wake_at` が今の起床予定と違う、本体が止まっているときは `409`。本文が正しい JSON でないか `wake_at` が無いか不正なら `400`。JSON 以外の Content-Type は `415`。

### 日中のモデルの設定

[個人のページの設定](ui-api.md#設定) と同じ backend の操作を使う。コンソール専用の設定は持たない。

- `GET /v1/console/settings` は `{selection, default, models}`（`ConsoleSettingsResponse`）。`selection` は保存した組、`default` は runner が知らせた本体の既定の組で、それぞれ無ければ `null`。`models` は runner が知らせた候補。候補の報告が無いか期限切れなら `models: []`、`default: null`。
- `PUT /v1/console/settings` は `{model, thinking}`（`ConsoleSettingsRequest`）を保存し、`200` で `GET` と同じ形を返す。`model` は `<provider>/<id>`、`thinking` はそのモデルの `thinking_levels` から選ぶ。候補に無いモデルや非対応の深さは `400`。夜の照合係と整理係の組は読み書きしない。
- runner は本体・サブエージェント・夜の振り返りの各ターンの前に設定を読み、同じセッションのまま反映する。進行中のターン（途中で打った言葉を含む）は変わらず、保存後に設定を読み取った次のターンから効く。

## 画面

画面は `packages/console` に置く。`@earendil-works/pi-tui` の版は runner の `@earendil-works/pi-coding-agent` と同じにする。

| キー | 操作 |
| --- | --- |
| `Enter` | 本体に送る。入力が `/approvals`・`/model`・`/wake`・`/quit` のときはその操作をする |
| `Ctrl+J` | 改行する |
| `Tab`・`Shift+Tab` | 本体（`main`）とサブエージェントを順・逆順に切り替える。選択中の名前は `[]` で囲む |
| `Page Up`・`Page Down` | 前・次のページを見る。末尾に戻ると新しい行を追う |
| `Ctrl+C` | どの画面からでも終わる |

- 見出しに、`snapshot` の `name`、眠りの状態と起きる予定、止まっているなら止めた時刻、気分を出す。時刻は backend のコンテナの時間帯（`TZ`）で描く。
- 本体と閉じていないサブエージェントを並べ、1 つを選んで見る。選んだエージェントの直近のターンと進行中のターンを、ブロックの順に描く。思考は「思考」（紫）、地の文は「本文」（端末の文字色）、打った言葉は「あなた」（緑）と書く。ツールの呼び出し（水色）は名前と引数を 1 行に収める。
- 書きかけは記録と区別し、進行中のターンの末尾に「書きかけ」と付けて薄く描く。ブロックが閉じなかったときも、ターンが終われば消す。
- ツールの結果は、`live` と `activity` で受けたものは先頭の 3 行までを各 1 行に収め、全体の行数とバイト数を描く。`recent` のものは大きさ（行数とバイト数）だけを描く。
- 打った言葉は「打った言葉とターン」のとおりに描く。
- 入力欄は本体を選んでいるときだけ使える。サブエージェントを選んでいる間は、入力欄を隠して「見るだけ」と示す。切り替えても下書きは残す。選んでいるサブエージェントが閉じたら本体に戻る。
- 送った言葉が `held` なら、起きたときに渡ることと起きる予定を示す。`409`（`paused`）なら、止まっていることを示し、打った文を入力欄に残す。
- `/wake` は、見出しに出している起きる予定を `wake_at` にして `POST /v1/console/wake` を呼ぶ。寝ていないとき、寝つく間（記憶を整理しているとき）、止まっているときは、呼ばずに理由を示す。
- `/model` は日中の保存済みの組と既定の組を示す。`↑`・`↓` でモデルを選び、`Enter` で思考の深さの候補に進む。深さを選んで `Enter` で保存する。`Esc` は保存せずに閉じる。候補が無いときはそのことを示す。
- `/quit` で終わる。
- 期限付きの許可の申請を、見出しの「承認待ち」の数と `/approvals` の一覧で見せる（[ADR-0138](adr/0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md)）。`↑`・`↓` で選び、`Enter` で詳細を開く。長い説明は `↑`・`↓` や `Page Up`・`Page Down` で読む。`Esc` で一覧に戻り、もう一度押すと閉じる。見せるだけで、コンソールからは答えられない。流れと画面の形は [access.md の「コンソールでの見せ方」](access.md#コンソールでの見せ方) にある。
- `kube` の申請も同じ一覧に並べる。権限の名前と長さを示し、住人の説明は分けて表示する（ADR-0142、未実装）。
- 描く文字（名前、思考、地の文、ツールの引数と結果、書きかけ、打った言葉）は、どれも端末の制御文字を無害化してから描く。改行とタブ以外の C0・C1 の制御文字と、ESC で始まる列は、そのまま端末に出さず、見える記号に置き換える。
