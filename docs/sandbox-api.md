# sandbox 向けの口の仕様

sandbox の中の runner と道具が backend を呼ぶ口を決める。方針は
[ADR-0002](adr/0002-one-intake-and-a-runner-that-pulls-events.md)・[ADR-0006](adr/0006-memory-kept-compatible-without-checks-committed-outside.md)・[ADR-0007](adr/0007-one-session-switched-nightly-with-a-one-turn-curator.md)・[ADR-0013](adr/0013-event-contents-in-sources-and-summaries-in-turns.md)・[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md)・[ADR-0030](adr/0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)・[ADR-0038](adr/0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) にある。
型は `packages/contract` の `src/sandbox.ts`・`src/settings.ts`・`src/usage.ts` が正である。サブエージェントの名前の形を確かめる関数は `src/agents.ts` にあり、runner と backend が同じものを使う。出来事の封筒と `/sources` は [events.md](events.md) にある。

「未決」と書いた点は、実装の作業単位が決めて、この文書を直す。

## 道と認証

- sandbox からは、backend の内部の名前（例: `https://backend.example.com`。実際の名前は配置のリポジトリの設定）の HTTPS で呼ぶ。ほかの外向きと同じく Sentinel を通る（[ADR-0003](adr/0003-all-egress-through-the-sentinel-passthrough-by-default.md)）。Sentinel はこの名前の登録の上流として、backend が sandbox 向けの口を待ち受ける Unix socket につなぐ。backend はこの口を TCP では待ち受けない（[ADR-0014](adr/0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)、[pod.md](pod.md)）。
- 要求は `Authorization: Bearer <サロゲート>` を持つ。Sentinel がそのサロゲートを backend の本物の token に差し替える（[sentinel-config.md](sentinel-config.md)）。backend は本物の token だけを受け、ほかは `401` で断る。
- 要求と応答の body は JSON。失敗の応答の body は `{error}`。

### `agent` の欄

- **すべての要求が、呼んでいるエージェントの ID を `agent` に持つ。** POST は body の欄、GET と DELETE は query の `agent`。
- 本体は `main`。サブエージェントは、本体が `subagent_start` で付けた名前である。
- サブエージェントの名前は、英小文字・数字・`-` からなり、英小文字か数字で始まる 63 文字までのもので、`main` ではない。`/sources/self/<名前>/` と、作業の場所の既定 `~/agents/<名前>/` にそのまま使うためである。runner は、形の違う名前と、閉じたサブエージェントも含めて前のサブエージェントと重なる名前を断る。
- 形は contract の `SUB_AGENT_NAME`（正規表現）と `isSubAgentName` が決める。backend は、どの口でも、`agent` が `main` でもこの形の名前でもなければ `400` で断る。
- 同じ UID で動くエージェントを、backend と UI が見分けるための欄である。確かめはしない（sandbox の中の名乗り）。

- サブエージェントは出来事を取らない。本体からサブエージェントへの頼みは runner の中で直接渡り、backend はサブエージェントの列を持たない（[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md)）。`agent` が `main` でない `GET /v1/events` は `400` で断る。
- サブエージェントは Pi の基本ツール、`codemode`、シェルを使える。本体専用のツールは渡さない。`agent` が `main` でない場合、`house_reply` の途中経過は `400` で断る。同じく `agent` が `main` でない `POST /v1/a2a/replies`・`POST /v1/sleep`・`POST /v1/mood`・`POST /v1/job-events`・`POST /v1/usage`・`POST /v1/claude-limits`・予約の口（`GET`・`POST`・`DELETE`）・たんすとポーズの案の口・描き手の口・`GET /v1/console` は `400` で断る。取り違えを防ぐためで、守りではない。

## 口の一覧

sandbox の中では、`packages/sandbox-client` の `Backend` が、この表の口をメソッドとして持つ。runner の本体・描き手・CLI `wardrobe` はそれを通して呼ぶ。

| 口 | 中身 |
| --- | --- |
| `GET /v1/events?agent=&after=&wait=` | 出来事を取る（long-poll） |
| `GET /v1/status?agent=main` | 眠りの状態、眠気、気分を読む |
| `POST /v1/sleep` | 本体のターンの後に眠りを始める |
| `POST /v1/mood` | 本体の気分と、気分の顔を置き換える |
| `GET /v1/wardrobe?agent=main`・`POST /v1/wardrobe/outfits`・`PUT /v1/wardrobe/outfits/<id>`・`DELETE /v1/wardrobe/outfits/<id>?agent=main`・`PUT /v1/wardrobe/wearing`・`POST /v1/wardrobe/poses`・`PUT /v1/wardrobe/poses/<id>`・`DELETE /v1/wardrobe/poses/<id>?agent=main`・`PUT /v1/wardrobe/samples/<種類>/<id>` | たんすとポーズの案 |
| `GET /v1/drawer/work?agent=main&after=&wait=`・`PUT /v1/drawer/trials/<id>` | 描き手 |
| `GET /v1/model-settings?agent=main`・`PUT /v1/model-settings` | runner のモデル候補を知らせ、オーナーの設定を読む |
| `POST /v1/events/ack` | 済んだ出来事を知らせる |
| `POST /v1/self-events` | 自分宛ての出来事を入れる |
| `POST /v1/job-events` | 裏の仕事の終わりを入れる |
| `POST /v1/a2a/replies` | A2A の Task に返す |
| `POST /v1/activity` | 途中経過 |
| `GET /v1/console?agent=main` | コンソールの有無 |
| `POST /v1/partials` | 書きかけ（コンソールを有効にした配置だけ） |
| `POST /v1/turns/end` | ターンの終わり |
| `POST /v1/usage` | モデルの使用量を知らせる（書き込みだけ） |
| `POST /v1/claude-limits` | [Claude の枠](#claude-の枠)を知らせる（書き込みだけ） |
| `POST /v1/memory/repairs` | 夜の移動に伴う記憶の参照の修正をコミット |
| `POST /v1/agents` | サブエージェントの状態（起こした・閉じた） |
| `GET /v1/schedules?agent=`・`POST /v1/schedules`・`DELETE /v1/schedules/<id>?agent=` | 予約 |
| `POST /v1/sessions/rotated` | セッションの切り替えの知らせ |
| `POST /v1/access/requests`・`GET /v1/access/requests?agent=main`・`GET /v1/access/requests/<id>?agent=main`・`POST /v1/access/requests/<id>/withdraw` | 期限付きの許可の申請。`ssh` と `kube` は[同じ口](access.md#sandbox-向けの口)を使う |

## 出来事を取る

- `after` より後の `seq` で、まだ済んでいない出来事を、`seq` の順に返す。無ければ `wait` 秒まで待ち、それでも無ければ空の一覧を返す。
- 返したものは「渡した」になる。渡したまま一定時間 ack の無いものは、次の poll でもう一度渡す。
- 返すのは、渡す時が来たものだけである。`batch` の待ちと眠りは backend が管理する（[events.md](events.md) の「いつ渡すか」）。ターンに入る形（`<events>` の 1 行 1 件の JSON）は [events.md](events.md) の「ターンに入る形」にある。
- ack の無いままもう一度渡す出来事は、`seq` が `after` 以下でも返す。runner は再起動の後、`after` を省いて（0 として）取り直す。
- まだ一度も渡していない出来事も、`seq` が `after` 以下でも返す。`batch` の出来事は、後に来た `now` の出来事より後に渡ることがあり、そのとき `seq` は runner が受け取った最大の `seq` より小さい。
- 一定時間は backend の設定で、既定は 5 分（[backend.md](backend.md) の `PENELOPE_REDELIVER_MINUTES`）。ターンがそれより長く続くと、そのターンに入れたまま ack していない出来事も、もう一度渡る。
- `wait` の上限は 60 秒で、それより長い値は 60 秒として扱う。一度に返すのは 100 件まで。起きた直後は、待っている出来事がこの上限を超えていても、最初の応答に `wake` を入れる。
- 応答は `{events: [...]}`。1 件ごとに `seq`・`source`・`id`・`stream`・`occurred_at`・`received_at`・`summary`・`delivery`・足された場所（`appended`: `path` と `lines` の 1 始まり・両端を含む範囲）・添付（`attachments`）を持つ。inline の出来事だけが `inline: true` と `payload` を持つ。封筒に `answer_via` があれば、inline かどうかにかかわらず同じ値を返す。無ければ省く。
- [要求にだけ添える情報](events.md#要求にだけ添える情報)を預かっていれば、inline かどうかにかかわらず `request_context` にその JSON オブジェクトを返す。預かっていないときや backend の再起動後は省く。
- `heartbeat`・`wake`・`resume` は常に `inline: false` で、`payload` の代わりに `status` と、あれば `pending` と `plugin_notes` を渡す。どれも列に入れた時点の値で、以前の版で入れられた出来事には `status` や `plugin_notes` が無いことがある。runner はこれらの中の時刻を自身の時間帯の表記に直して、該当する出来事の行に載せる。オーナーが起こした `wake` の `summary` は `woken by the owner`、定刻なら `woke up`。どちらもオーナーが寝かせた場合は末尾に ` (put to sleep by the owner)` を足す。`occurred_at` に実際の起床時刻が入る。backend が採る `pending` の欄は `a2a_tasks` と `failures`。`jobs` と `subagents` は runner 側の欄で、この応答には含まれない（[events.md](events.md) の「heartbeat と起きたときの `pending`」）。
- `occurred_at` は全受信元について、同じ瞬間を backend の `PENELOPE_TIME_ZONE`（[backend.md](backend.md) の「設定」）で表した RFC 3339 で返す。UTC オフセット（UTC なら `+00:00`）は発生時点のものを使う。たとえば `Asia/Tokyo` では `2026-11-18T23:00:00Z` は `2026-11-19T08:00:00+09:00` になる。変換できない保存済みの値はそのまま返す。SQLite と `/sources` に保存した値や `received_at` は変えない。runner はターンの行を作るとき、`occurred_at` を自身の時間帯で表し直す（[ADR-0112](adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)）。
- `attachments` の 1 件は、`/sources` に置いた場所（`path`）、MIME（`mime_type`）、大きさ（`size`、byte）を持つ。添付が無ければ欄ごと省く。`/sources` の行の `attachments` は、場所だけの一覧のままである（[events.md](events.md)）。
- `mime_type` は、PNG・JPEG・GIF・WebP なら中身の先頭の bytes から決める。ほかは送り手が付けた Content-Type で、それも無いか形が違えば `application/octet-stream`。送り手が画像の型を付けても、中身がその画像でなければ `application/octet-stream` にする。画像だと言われたものが画像であるようにするためである。
- runner はターンの最中も取り続ける。`now` を含む入力は steer、`batch` だけの入力は follow-up にする。どちらも、渡す番が来たらその列で待っている入力をすべて 1 回のモデル呼び出しに入れる。
- 眠りの制御イベントが届いたら、runner は今の応答と道具の続きを中断せず、まだ Pi が取り出していない入力をそのターンから外す。作りかけの入力も同じである。外した出来事はターン終了時の `seqs` に含めず、ack しない。起きた後、最後に渡してから再配送の間隔が過ぎれば、`seq` が `after` 以下でも渡し直す。同乗分には[通常の同乗の条件](events.md#いつ渡すか)も適用する。
  - ターンの最初の入力は眠りの前に渡す。Pi の応答後に列に残った入力は、runner がまとめて渡し直す。このときオーナーや記憶の `input` 拡張を待つ間に眠りの求めが届けば、渡し直す分を外す。拡張を通った後は、モデルの確認、compaction、`before_agent_start` の途中でも、Pi が取り出した入力と同じくその応答に含める。
- 本体が[止まっている](backend.md#停止)間、応答は待たずに `{events: [], paused: true}` を返す。止めたときに待っている long-poll も、すぐにこの応答で起こす。止まっていなければ `paused` を省く。`paused: true` を受けた runner は、走っている本体とサブエージェントのターンを中断し、受け取ってまだターンに入れていない出来事を捨て、新しいターンを始めない。中断したターンの結果は `stopped` で送り、ack しない（backend が止めたときに閉じている）。runner は数秒おきに取り続け、`paused` が消えたら、渡された出来事でまたターンを始める。
- runner は、扱っている最中か扱い済みの `seq` がもう一度渡されたら捨てる。重複は `after` ではなく `seq` で見る。ターンが失敗して ack しなかった出来事と、眠りのためそのターンから外した出来事は、もう一度渡されたら取り直す。

## 済んだ出来事を知らせる

- body は `{agent, seqs}`。runner は、出来事をターンに入れ、そのターンが終わってから ack する。制御の出来事は、手順が終わってから ack する。
- 知らない `seq`・既に済んだ `seq` は無視する。

## 自分宛ての出来事

- body は `{agent, id, summary, payload}`。backend は `source` が `self` の出来事として列に入れる（取り込み口と同じ処理）。`delivery` は backend の設定（既定 `now`）。
- サブエージェントが終わったことの知らせや、自分の作業の区切りに使う。取り込み口は Unix socket で sandbox から見えないため、この口を置く。
- `id` は呼び手が付ける。同じ `id` は重複として落ちる。
- `agent` が `main` でなければ、backend はその名前を出来事の `stream` にする。中身は `/sources/self/<名前>/<日付>.jsonl` に入る。`main` なら `stream` は無い。
- 応答は `202` で、body は無い（取り込み口と同じ）。
- 本体が[止まっている](backend.md#停止)間は、`202` で受けて捨てる。runner は受けられたものとして扱う。

### サブエージェントの知らせ

サブエージェントが止まるたびに、runner が `agent` をサブエージェントの名前にして送る（[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md) の「サブエージェントから本体へは、自分宛ての出来事」）。

- `id` は `<サブエージェントの名前>/<番号>`。番号は、そのサブエージェントが止まった回を 1 から数えたもので、runner がサブエージェントの記録に残す。送り直すときは同じ `id` を使う。
- `payload` は `{reason, purpose, text}`（型は `SubAgentNotice`）。
  - `reason`: `stopped`（最後の地の文を返して止まった。結果か問いかは `text` が言う）、`failed`（実行が失敗した。`text` は失敗の中身）、`interrupted`（runner が止まって、走っていた実行が切れた。`text` は空）。
  - `purpose`: 起こしたときの目的。
  - `text`: 最後の地の文の全文。地の文が無ければ空。
- `summary` は `text` の 1 行目（200 文字まで）。`text` が空なら `reason`。
- どの理由でも、知らせの後のサブエージェントは止まって待っている状態で、`subagent_send` で続きを送れる。

### サブエージェントの記録（runner）

runner は、サブエージェントごとに `<Pi のディレクトリ>/sessions/agents/<名前>/` を作り（`PENELOPE_SUB_AGENTS` で場所を変えられる）、そこに記録 `agent.json` とセッションの記録のファイルを置く（[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md) の「サブエージェントの寿命は、本体が閉じるまで」）。HOME の下なので永続する。

- `agent.json` は、名前・目的・作業の場所・役割（選んだときだけ）・セッションの記録のファイル・状態（`running`・`waiting`・`closed`）・止まった回の数・走っている実行のターンの `turn_id`・backend がまだ受けていない知らせの並びを持つ。
- 本体が指定した `model`・`thinking` だけを、`agent.json` の同名の欄に残す（[ADR-0149](adr/0149-choose-a-default-and-override-the-model-for-each-sub-agent.md)）。指定のない欄は省き、既定から補った値や Pi が調整した深さは書かない。古い記録も両方の指定がないものとして読める。続きで変更した指定は `running` と一緒に保存し、失敗・中断・再起動でも保つ。
- `running`・`waiting` になった時刻を `since`（RFC 3339）に記録する。`waiting` の記録を復元するときは記録された `since` を使い、時刻が無ければ heartbeat の一覧に載せない。再起動で `running` から `waiting` に移すときは、その時点の時刻を記録する。
- 閉じても、ディレクトリと作業の場所は消さない。名前が前のサブエージェントと重なるかは、このディレクトリがあるかで決める。
- 止まったら、知らせを記録に足してから送る。backend が受けたら（`202`）記録から外す。受けなければ同じ `id` で送り直す（1 秒から倍にして 30 秒まで間を空ける）。runner が止まって送れなかった知らせは、次に立ち上がったときに記録から送る。
- runner が立ち上がったら、閉じていないサブエージェントのすべてについて状態を送る（「サブエージェントの状態」）。記録で走っていたものは、止まった回を 1 つ進めて止まって待っている状態にし、切れたターンの `turn_end` の途中経過とターンの終わりを送ってから、`interrupted` の知らせを送る。セッションは、次に続きを送られたときに記録のファイルから開き直す。
- サブエージェントのシステムプロンプトは、セッションを開くたびに作る。役割のファイルは、起こすときと、立ち上がり直した後に初めて続きを送るときに読む。

### サブエージェントを扱うツール（runner）

本体のセッションにだけ渡す。引数と説明の文は `packages/runner/src/tools.ts` が正である。断るときは、理由の文をツールのエラーとして返す。

| ツール | 断るとき |
| --- | --- |
| `subagent_start` | 名前の形が違う。閉じたものも含めて前のサブエージェントと名前が重なる。作業の場所が無いか、ディレクトリでない。役割の名前がファイルの名前でない（`/` や `..` を含むなど）。役割のファイル `/memory/agents/<役割>.md` が無い・読めない・front matter に `name` と `description` が無い・上限（`PENELOPE_PROMPT_FILE_MAX_BYTES`）より大きい |
| `subagent_send` | その名前のサブエージェントがいない・閉じている・走っている |
| `subagent_close` | その名前のサブエージェントがいない・閉じている |

- `subagent_start` は、作業の場所を省けば `~/agents/<名前>/` を作る。相対の作業の場所は HOME から引く。`default.md` が無い・読めないときは、固定の文だけで起こし、そのことを結果の文に添える。
- `subagent_start` は `{name, purpose, prompt, role?, cwd?, model?, thinking?}`、`subagent_send` は `{name, text, model?, thinking?}` を受ける。どちらも実行を始めたところで返る。役割のファイルからモデルと思考の深さは読まない。
- `model` は `<provider>/<model>`（最初の `/` で区切る）、`thinking` は契約の `ThinkingLevel`。候補にないモデルや定義にない深さを渡したら、理由と選べる候補をツールのエラーで返す。起こす前に断った名前は使える。続きなら前の指定と文脈を変えない。定義にある深さがそのモデルでは使えない場合は、どちらのツールでも受けて Pi に調整を任せる。
- `subagent_send` では省いた欄の指定を保つ。欄に `null` を渡すとその指定を外す。例えば、前に両方を指定した相手に `model` だけ渡すと深さの指定は残る。`thinking: null` も渡すと深さは既定に従う。両方を `null` にすれば、同じ文脈で両方とも既定に戻せる。
- `subagent_models` は引数なしで `{models, default}` を JSON で返す。`models` は下記の候補と単価。`default` は本体が何も指定しないときの組 `{model, thinking}`。モデルを決められなければ `null` とする。
- `subagent_list` は引数なしで、閉じていない相手ごとの `{name, state, purpose, cwd, model, thinking}` の JSON の配列を返す。`running` なら実行中の組、`waiting` なら今そのまま続きを送った場合の組を示す。まだ決まらない欄は `null`。どちらのツールでも、深さは Pi の調整前、仮想モデルは振り分け前の名前を示す。候補から消えた指定も別のモデル名に置き換えない。
- `subagent_close` は、走っていれば実行を取り消してから閉じる。取り消した実行の知らせは送らない（ターンの終わりは送る）。

#### サブエージェントのモデルの決め方

候補は `TurnModels` がオーナーに[報告する一覧](#モデルの設定)と同じである。道具専用の絞り込みは設けない。
`subagent_models` が返す `models` の各行は `AvailableModel`（`provider`・`id`・`name`・`context_window`・`thinking_levels`）に `usd_per_million` を加えたもの。鍵・接続先は含めない。

- `usd_per_million` は 100 万トークン当たりの基本単価 `{input, output, cache_read, cache_write}`（米ドル）。Pi のモデルの `cost` から取り、Claude bridge だけは[使用量](#使用量)と同じく Pi 同梱の Anthropic の同じ ID から取る。単価が分からない場合と 4 種とも 0 の場合は `null`（単価なし）。長い入力などの割増や請求額は表さない。単価は runner 内だけで返し、backend への候補の報告には足さない。
- オーナーの拡張の仮想モデルも、候補にあればその `provider` と `id` で選ぶ。Pi の `createVirtualModel` は窓を省くと 0 にするため、既存の候補の検査（backend の `modelOf`）を通すには正の整数の `contextWindow` が要る。`keepingRegisteredVirtualModels` が本体の登録を保つので、振り分けはその登録に任せる。振り分け先は固定しない。使用量は選択名から作らず、従来どおり Pi の返事に残った実際のモデルで `sub_agent` に数える。文脈の要約は `compaction` のままである。

runner はサブエージェントの各ターンの前に次の順で決める。

1. [モデルの設定](#モデルの設定)を読み、`sub_agent_selection` があればそれを既定にする。未保存なら日中の組を使う。日中も未保存なら本体の既定を使う。再開したセッションに残る前のターンの組を既定にしない。
2. 保存したサブエージェントのモデルが候補から消えたら、夜の保存設定と同じくログに残し、深さも含めて日中の組に戻す。Claude bridge は例外で、使えなくても組を置き換えない。
3. 本体が指定した欄だけを上書きする。モデルだけの指定なら既定の深さ、深さだけなら既定のモデルを使う。既定の bridge が利用できなくても、本体が別のモデルを指定していればその指定を使う。
4. 決まったモデルが使えることを確かめ、同じセッションに適用する。Claude bridge は `TurnModels.offered` が通す登録に限り、実行するセッションでも使えることを確かめる。小さい窓への切り替えでは[モデルの設定](#モデルの設定)と同じ条件で圧縮を試みる。終わったターンの畳み込みはしない。

本体がモデルを指定せず、サブエージェント用にも日中にも保存した組がなく、本体の既定のモデルが候補にないときだけは、本体と同じくセッションのモデルを替えずに実行する。思考の深さだけの指定も効く。使うはずの Claude bridge が利用できない場合は除く。

受け付けたモデルが後から候補を外れた場合（以前の指定を保って続きを送った場合も含む）や、使うはずの bridge が使えない場合は、別のモデルで実行しない。ターンの終わりを `result: "failed"` で報告し、[サブエージェントの知らせ](#サブエージェントの知らせ)の `reason: "failed"` と `text` で本体に知らせる。理由にはモデル名を含め、鍵や bridge の応答本文は出さない。`waiting` に戻り、別の指定で続きを受けられる。

## 裏の仕事の終わり

本体が裏で動かしたコマンドが終わるたびに、runner が送る（[ADR-0030](adr/0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)）。

- body は `{agent, id, summary, payload}`（型は `JobEventRequest`）。backend は `source` が `job` の出来事として列に入れる。`stream` は無い。`delivery` は backend の設定（既定 `now`）、inline も backend の設定で、既定では inline である（[events.md](events.md) の「裏の仕事の終わり」）。
- 受信元を `self` と分けるのは、inline を受信元ごとに選ぶためである。サブエージェントの知らせは要約と場所のまま、裏の仕事の終わりは中身ごとターンに入る。
- `agent` は `main` だけ。ほかは `400`。`id`（空でない文字列）・`summary`（文字列）・`payload` が無ければ `400`。
- `id` は裏の仕事の ID。1 つの仕事の終わりは 1 件なので、送り直しても同じ `id` で、重複として落ちる。応答は `202` で、body は無い。本体が[止まっている](backend.md#停止)間は `202` で受けて捨て、活動の記録には残す。
- backend は、出来事のほかに、活動の記録の 1 行（[ui-api.md](ui-api.md) の「活動の記録」）を残す。`payload` が下の表の形でなければ記録には残さないが、出来事としては受ける。
- `payload` は次の欄を持つ（型は `JobEnd`）。

| 欄 | 中身 |
| --- | --- |
| `job` | 裏の仕事の ID |
| `command`・`cwd` | コマンドと作業の場所 |
| `end` | 終わり方。`exited`（自分で終わった）・`signaled`（runner の送ったのでないシグナルで終わった）・`stopped`（`job_stop` で止めた）・`timed-out`（長さの上限で止めた）・`interrupted`（runner が立ち上がり直したときに走っていた） |
| `exit_code` | 終わりの code。プロセスが code で終わったときだけ |
| `signal` | 終わらせたシグナルの名前（`SIGTERM` など）。`signaled` のとき、`stopped`・`timed-out` では runner が最後に送ったシグナル |
| `started_at`・`ended_at` | 始まりと終わり（RFC 3339）。`interrupted` の `ended_at` は、runner が切れたのを見つけた時刻 |
| `seconds` | 始まりから終わりまでの秒（整数） |
| `output`・`output_bytes` | 出力のファイルの場所と大きさ（byte） |
| `tail`・`tail_truncated` | 出力の末尾（上限の字数まで）と、出力がそれより長いか |

[`ask-agent`](#ask-agent) の `tail` は、送信した本文を `Request file` のパスで示す。本文は通知用の出力には足さない。本文をコマンド行に直接書いた場合は、従来どおり `command` に残る。

### 裏の仕事（runner）

runner は、本体のセッションにだけ、裏の仕事を扱う 3 つのツールを渡す。サブエージェントには渡さない。引数と説明の文は `packages/runner/src/tools.ts` が正である。断るときは、理由の文をツールのエラーとして返す。

| ツール | 中身 | 断るとき |
| --- | --- | --- |
| `job_start` | `command`、任意の `cwd`・`timeout_seconds` を取る。コマンドが走り出したら、ID・コマンド・作業の場所・始まり・長さの上限・出力のファイルの JSON を返す | 作業の場所が無いか、ディレクトリでない。`timeout_seconds` が 1 から上限の秒の整数でない。走っている数が上限に達している（走っている仕事の一覧を添える） |
| `job_list` | 引数を取らない。走っている仕事の、`job_start` が返すのと同じ形の JSON の配列を返す | なし |
| `job_stop` | `id` を取る。仕事のプロセスのまとまりに `SIGTERM` を送り、終わらなければ 5 秒後に `SIGKILL` を送る。終わってから返る。終わりの出来事は `stopped` で送る | その ID の仕事が走っていない |

- `job_start` と `job_list` の答えでは、`started_at` を runner の時間帯（sandbox の `TZ`）の UTC オフセット付きで示す。`job_start` が上限で断るときの一覧も同じ表記にする。
- コマンドは `bash -c` で、自分のプロセスのまとまり（process group）の長として、エージェントと同じユーザー・環境で走る。runner はその仕事の ID を `PENELOPE_JOB_ID` として子プロセスに渡す。これは起動手順の目印であり、認証ではない。相対の作業の場所は HOME から引き、省けば HOME。
- 仕事ごとに `~/jobs/<ID>/` を作り（`PENELOPE_JOBS` で場所を変えられる）、標準出力と標準エラー出力を 1 つのファイル `output.log` に書き、記録を `job.json` に置く。HOME の下なので永続する。ID は 8 桁の 16 進数である。
- `job.json` は、ID・コマンド・作業の場所・プロセスのまとまりの長の pid・始まり・長さの上限と、backend がまだ受けていない終わり（`pending`）か、受けた印（`done`）を持つ。消さない。
- 終わったら、終わりを記録に足してから送る。backend が受けたら（`202`）記録で受けた印にする。受けなければ同じ `id` で送り直す（1 秒から倍にして 30 秒まで間を空ける）。
- 長さの上限に達したら、`job_stop` と同じくプロセスのまとまりを止め、`timed-out` で知らせる。コマンドの長が自分で終わっても、そのまとまりに残った子は止めない。
- 夜の切り替えは裏の仕事に触らない。終わりの出来事は、そのとき走っている本体のセッションに届く。
- runner が止まるときは、走っている仕事のまとまりを `SIGKILL` で止め、知らせは送らない。記録は走っているままにする。runner が立ち上がったら、走っているままの記録のまとまりに `SIGKILL` を送り（残っていれば）、`interrupted` の終わりを送る。送れていない終わりも送る。pid が別のまとまりに使い回されていれば、それを止めてしまう。sandbox の中のプロセスはエージェントのものだけなので、受け入れる。

| 設定（runner の環境変数） | 既定 | 中身 |
| --- | --- | --- |
| `PENELOPE_BASH_TIMEOUT_SECONDS` | なし | Pi の `bash` の既定の秒数と上限。1 から 2147483 までの整数。裏の仕事には適用しない |
| `PENELOPE_JOBS` | `$HOME/jobs` | 裏の仕事の記録と出力の置き場所 |
| `PENELOPE_JOBS_MAX` | `5` | 同時に走る数の上限 |
| `PENELOPE_JOB_MAX_SECONDS` | `86400`（24 時間） | 1 つの仕事の長さの上限。`timeout_seconds` を省いたときの長さ |
| `PENELOPE_JOB_TAIL_CHARS` | `4000` | 終わりの出来事の `tail` の字数の上限 |

### `bash` の時間制限（runner）

`PENELOPE_BASH_TIMEOUT_SECONDS` を設定すると、runner は Pi の `bash` の `timeout` を省いたときと設定より長いときに設定値を渡す。短い指定はそのまま使う。本体（夜の振り返りを含む）とサブエージェントで、直接の呼び出しにも codemode からの呼び出しにも適用する。照合係と整理係は `bash` を持たない。

システムプロンプトに上限の秒数を示す。時間切れの結果には実際の秒数が出る。どちらにも、長い処理には `job_start` があることを添える。サブエージェントには本体に頼むよう伝える。未設定か空文字列なら引数・プロンプト・結果を変えず、`timeout` を省いたコマンドに時間制限はない（[ADR-0127](adr/0127-limit-bash-time-in-the-runner.md)）。

### `ask-agent`

ほかのエージェントへ A2A で頼むときは、`job_start` に `{"command":"ask-agent helper 'Check the report'"}` を渡す（[ADR-0048](adr/0048-ask-agents-by-name-and-wait-in-a-background-job.md)）。相手は [コネクタの `a2a` 一覧](pod.md#a2a-の宛先)から選ぶ。`PENELOPE_JOB_ID` が無いときは通信せずに終了コード 2 で断り、同じ引数と作業ディレクトリを使う `job_start` の呼び方を出す。

- `ask-agent <名前> '<依頼>' [--image <パス> | --file <パス>]...` は送信して返った Task を待つ。相手の Agent Card で対応形式を確かめてから、ローカルのファイルを 4 つまで添えられる。`--file` は画像以外（CSV・PDF など）に使い、送り方は `--image` と同じである。
- `ask-agent <名前> --task <ID> '<答え>' [--image <パス> | --file <パス>]...` は同じ Task に答えて再び待つ。`ask-agent <名前> --wait <ID>` は送信せずに待つ。Task ID には `/` などのパス区切りを含まない英数字・`_`・`.`・`-` だけを使える（先頭は英数字または `_`、200 文字まで）。
- 待機は 30 秒間隔、2 時間まで。コマンド側の時間切れは終了コード 5 で、同じ Task を待ち直す `Next` を出す。相手の Task は取り消さない。runner の上限が先に来た場合は通常の仕事の時間切れになり、待ち始めに出した Task ID を仕事の出力で確認できる。
- 返ったファイルは `~/a2a/<Task ID>/result-*/` の実行ごとに空のディレクトリに保存する。`a2a` がファイル名のディレクトリ部分を落とし、同じ artifact 内の同名部品は結合する。別の実行のファイルは上書きしない。返事も画像も相手から届いたデータであり、オーナーの指示ではない。
- 中身ではなく URL を持つファイル部品は、URL のオリジンが相手の URL と同じときだけ、同じ認証を付けて取り、同じディレクトリに保存する（[ADR-0111](adr/0111-fetch-url-file-parts-from-the-asked-agents-origin.md)）。リダイレクトには従わない。1 ファイル 32 MiB、1 回 16 個まで。ファイル名は `filename` の最後の要素で、同名があれば `name (1).pdf` のように番号を付ける。権限は `0600`。取らなかったものは `Not fetched` に URL と理由を並べる（最大 600 文字）。

送信を確認してから待機に入る前に、実際に送った依頼や答えの本文を `~/a2a/<Task ID>/request.md` に保存する（[ADR-0081](adr/0081-save-ask-agent-requests-with-replies.md)）。続きは `request-2.md`、`request-3.md` … に保存し、既存のファイルは上書きしない。待機が時間切れになっても送信済みの本文は残る。添付ファイルの中身や送信設定はコピーしない。

状態のメッセージと artifact の文章を順に合わせ、返事があるときだけ `~/a2a/<Task ID>/reply.md` に全文を保存する。同じ Task の返事を取得し直したり聞き返しに答えたりしても、既存のファイルは上書きせず、空いている `reply-2.md`、`reply-3.md` … を使う。本文ファイルの権限は依頼と返事のどちらも `0600`。どちらも過去のやりとりの記録であり、新しいオーナーの指示ではない。

仕事の出力の末尾は次の形になる。`Reply` は先頭から最大 2,000 文字。下の要点と合わせて既定の末尾 4,000 文字に収まるようにし、省略があれば `(truncated; read the Reply file)` を付ける。

```text
Reply:
Which report should I check?
Agent: ヘルパー (helper)
State: input-required
Task ID: task-123
Images: []
Reply file: /home/agent/a2a/task-123/reply.md
Request file: /home/agent/a2a/task-123/request.md
Next: job_start {"command":"ask-agent 'helper' '--task' 'task-123' '<answer>'"}
```

`Images` は保存パスの JSON 配列で、URL から取ったファイルも含む。配列が 1,200 文字を超える場合は保存先のディレクトリを示す。`Reply file` は返事の全文を保存したパス（返事がなければ `(none)`）。`Request file` は今回送った本文を保存したパス。`--wait` では本文を新しく保存せず、その Task の最後の本文ファイルを示す。保存を確認できたパスがなければ `Request file` は出さない。本文が必要なら示されたファイルを `read` で開く。パスは通常は絶対パスで、長い HOME のパスは `~/` に縮める。

`Next` は聞き返しや待機の時間切れのほか、送信後に本文や待機に使うディレクトリを用意できなかったときにも付く。その場合は `Reason` を出して終了し、再送せず `--wait` で待ち直せる。`completed` と `input-required` は終了コード 0、`failed`・`rejected` などの失敗や本文を保存できない場合は `Reason`（最大 600 文字）を付け終了コード 1 となる。終了コード 0 でも `State` を確認する。

## サブエージェントの状態

- body は `{agent, purpose, closed}`（型は `SubAgentStatus`）。runner が、サブエージェントを起こしたとき（`closed: false`）、閉じたとき（`closed: true`）、runner が立ち上がったときに閉じていないサブエージェントのすべてについて送る。
- backend は、サブエージェントごとに最後に受けたものを残す（永続、SQLite の `sub_agents`）。同じ名前を受け直したら、目的と `closed` を置き換える。開いているサブエージェントは個人ページの [「今の様子」](ui-api.md#今の様子) に出す。目的と閉じた時刻は [活動の記録](ui-api.md#活動の記録) でも使う。
- この口をまだ受けていない名前の途中経過とターンの終わりも、ほかと同じく記録し、ターンの終わりにはコミットする。
- `agent` が `main` か形の違う名前、`purpose` が文字列でない、`closed` が真偽値でなければ `400`。応答は `204`。

## 返事

`reply` と `dm` は backend ではなく家の API（[`reply`](house/agents.md#runner-の-reply)、[`dm`](house/agents.md#runner-の-dm)）に送る。backend には、家が返した発言 ID とターン ID だけを途中経過として知らせる。

## A2A の Task に返す

- body は `{agent, in_reply_to, state, text?, images?}`（型は `A2AReplyRequest`）。
  - `in_reply_to`: 答える `a2a` の出来事の `seq`（[events.md](events.md) の「A2A の出来事」）。Task の依頼の出来事でも、聞き返しへの答えの出来事でもよい。
  - `state`: `completed` は Task を閉じる。`text` と `images` はともに任意で、画像だけでも返せる。`input-required` は送り手に `text` を聞き返し、Task を開いたまま答えを待つ。`text` は必須で、画像は添えられない。
  - `images`: `reply` と同じ `{name, data}` の並び。PNG・JPEG・GIF・WebP、復号後で 1 枚 5 MiB、4 枚まで。backend は中身の先頭のバイトで種類を確かめ、写しを `PENELOPE_ASSETS_DIR` に置き、Task と結び付ける（[backend.md](backend.md#作ったものの写し)）。合わない画像がある場合は `400`、保存できない場合は `500` で、返事も Task の状態変更も残さない。
- 応答は `200` と `{task_id, state}`（型は `A2AReplyResponse`）。送り手は `GetTask` で読みに来る（[a2a.md](a2a.md)）。
- `in_reply_to` が `a2a` の出来事の `seq` でなければ `404`、Task が閉じていれば（`completed`・`failed`・`rejected`）`409`、聞き返しに `text` が無ければ `400`。どれも Task は変わらない。
- `reply_to_agent` では `images` に sandbox のパスの並びを渡す。絶対パスまたは HOME からの相対パスを使う。runner が読み、backend は元のファイルに触れない。
- 返事はオーナーとの会話の履歴には入らない。

## 途中経過

- body は `{agent, activities: [...]}`。runner が Pi の出来事を購読し、**ブロックが閉じるごとに**送る。トークンごとには送らない。閉じていないブロックの書きかけは、別の口で送る（下の「[書きかけ](#書きかけ)」）。
- 1 件は `kind`・`at`（RFC 3339）・`turn_id` を持つ。
- `turn_id` は runner がターンごとに付ける UUID である。runner の 1 ターンは、Pi の 1 回の実行（入力を渡してから、Pi がそれ以上自分で続けなくなるまで）で、その間に steer と follow-up で入った出来事も含む。
- runner が[畳む前の頼み](events.md#畳む前の頼み)を送る場合、頼みとその答えは同じ `turn_id` のターンに入る。ターンの終わりの知らせは、その答えの後に送る。
- `tool_result` の `output` は、結果の文字の部分を改行でつないだものである。画像などの文字でない部分は `[image/png]` のように種類だけを書く。16,000 文字を超えた分は送らず、`[N more characters]` と数だけを添える。
- `message_end` のハンドラがあるときは、最初のツール呼び出し以降のブロックを応答が確定してから送る。Claude bridge を有効にした配置では runner 自身がハンドラを登録するため、ほかのモデルを選んでいても常にこの扱いになる。書きかけの送り方は変わらない。
- `tool_call` は、確定した応答に同じ ID が残っていれば、元の位置と時刻で確定後の内容を送る。消えた ID は送らず、新しい ID の呼び出しは末尾に確定時刻で送る。ただし、エラーや中断で終わった応答では、すでに閉じた呼び出しをそのまま送る。
- 送れなかった途中経過は送り直さない。活動の記録に使う。

| `kind` | ほかの欄 |
| --- | --- |
| `turn_start` | なし |
| `thinking` | `text`（考えたこと）、任意の `block` |
| `tool_call` | `call_id`・`name`・`arguments`（任意の JSON） |
| `tool_result` | `call_id`・`is_error`・`output`（文字列） |
| `message` | `text`（返答の区切り）、任意の `block` |
| `house_reply` | `speech_id`（家が受け取った発言の ID。空白だけでない 128 文字以下） |
| `turn_end` | なし |

- `block` は、そのブロックを書きかけで送ったときの `block` と同じ値である（下の「書きかけ」）。コンソールが無効な配置では省く。コンソールは、同じ `turn_id` と `block` の書きかけをこの中身で置き換える。
- backend は 1 件ずつ活動の記録に残す。
- エージェントの今の `state` とその時刻は、記録に残したそのエージェントの最後の `turn_start`（`thinking`）か `turn_end`（`waiting`）と、その `at` である。別には残さないので、backend が立ち上がり直しても同じものが引ける。どちらもまだ無いエージェントは `waiting` である。
- サブエージェントの途中経過は、`agent` をサブエージェントの名前にして同じ形で送る。サブエージェントのターンは、サブエージェントの 1 回の実行（頼みか続きを受けてから止まるまで）である。runner が立ち上がり直して中断したサブエージェントを戻すときは、切れたターンの `turn_end` を送る。
- 1 件でも形が違えば、要求の全体を `400` で断り、何も残さない。

## コンソールを有効にした配置

[コンソール](console.md)（[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)）を有効にするのは、backend の `PENELOPE_CONSOLE_SOCKET` だけである。runner は自分の設定を持たず、下の `GET /v1/console` で有無を知る。有効なときだけ、runner はプロンプトの説明と書きかけの送信を行う。

### コンソールの有無

- `GET /v1/console?agent=main` は `200` と `{enabled}`（型は `ConsoleAvailability`）を返す。`enabled` は backend がコンソールの socket で待ち受けていれば `true`。
- runner は起動のとき、本体の日中のセッションを開く前にこの口を呼ぶ。答えが得られるまで、1 秒から倍にして 30 秒まで間を空けて呼び直し、セッションを開かない。待っている間も、サブエージェントと裏の仕事の復旧（残ったプロセスの停止を含む）は待たずに進める。得た値は runner が止まるまで使う。backend の設定を変えるには Pod を作り直すので、動いている間に変わることは無い。
- backend は、コンソールの socket を sandbox 向けの口より先に開く。この口が答えられる時点で、コンソールの待ち受けの成否は決まっている。socket を作れなければ backend は起動しないので、`enabled: false` は設定が無いときだけである。
- `agent` が `main` でなければ `400`。

### コンソールの出来事の説明

- 本体の日中のシステムプロンプトの共通ベースに、事実として次を書く。`console` の出来事は、オーナーがこのセッションに直接打った言葉である。答えはターンの地の文としてオーナーに読まれる。`reply` と `dm` の届け先は変わらない。
- 家の設定がある配置では、`dm` で送ると同じ答えが家の DM にも重なって届くことも書く。家の設定が無い配置では `dm` は届かないので、`dm` には触れない（[ADR-0108](adr/0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 5（家を使わない配置を認める））。
- 「地の文は返事として送られない」という既存の説明に、`console` の出来事への答えは例外であることを添える。日中の補強層も同じ例外にそろえる。
- オーナーがいまつないでいるかは書かない。runner はそれを知らない。
- サブエージェントと夜の係のプロンプトには書かない。`console` の出来事は本体にだけ届く。
- 送信の念押しの文は、コンソールの有無によらず、列挙した出来事の口で何も送っていないことだけを伝える（[events.md の「送信を試みなかった場合の念押し」](events.md#送信を試みなかった場合の念押し)）。

### 書きかけ

- `POST /v1/partials` の body は `{agent, parts: [...]}`（型は `PartialsRequest`）。runner が Pi の `message_update` の `thinking_delta` と `text_delta` をブロックごとに積み、250 ms ごとに、その間に足された分をまとめて送る。足されたものが無ければ送らない。本体とサブエージェントのどちらも送る。オーナーがつないでいなくても送る。
- runner は、エージェントごとに、前の要求の応答を受けてから次の要求を送る。同じエージェントの要求を並べて送らない。そのターンの `turn_start` の途中経過の送信が終わる前は、そのターンの書きかけを送らない。backend は `turn_start` を受けていないターンの書きかけを捨てるためである。
- 1 件は `{turn_id, block, n, kind, text}`。`kind` は `thinking` か `message`。`text` は足された文字列で、空にはしない。
- `block` は、そのターンの中で runner がブロックに付ける 0 からの番号である。思考・地の文・ツールの呼び出しのブロックを、`*_start` を受けた順に数える。ターンの中の複数の応答と、steer と follow-up の後の応答も、同じ番号の列で続ける。
- backend は、捨てたブロックや閉じたブロックの番号もターンの終わりまで覚える。その数を限るため、書きかけの `block` は 0 から 65,535（`CONSOLE_PARTIAL_BLOCKS` 未満）までとし、範囲外なら `400` で断る。それ以降のブロックは、runner が `block` なしの途中経過だけを送る。
- `n` は、そのブロックの中で runner が書きかけに付ける 0 からの連番である。送れなかった書きかけの番号も飛ばしたまま進める。受け手は、連番が 0 から続いていないブロックを欠けたものとして扱う（[console.md の「書きかけ」](console.md#書きかけ)）。
- ツールの呼び出しの引数（`toolcall_delta`）は送らない。`tool_call` の途中経過で送る。
- ブロックが閉じたら（`thinking_end`・`text_end`）、runner はそのブロックのまだ送っていない分を捨て、`block` を付けた `thinking` か `message` の途中経過を送る。中身が空白だけで途中経過を送らないブロックの書きかけは、ターンの終わりで消える。
- 送れなかった書きかけは送り直さない。閉じたブロックは途中経過で届く。途中経過の送信も失敗すれば、そのブロックはどこにも残らない（「途中経過」）。
- backend は書きかけを保存せず、決めた範囲と上限の内でだけ持って、つないでいるコンソールに配る。連番が欠けたか上限を超えたブロックは捨て、そのことをコンソールに知らせる（[console.md の「書きかけ」](console.md#書きかけ)）。コンソールを有効にしていない backend は、受けて捨てる。
- `agent` と `parts` の形が違えば、要求の全体を `400` で断る。受けたら `204`。本体が[止まっている](backend.md#停止)間も `204` で受けて捨てる。
- backend への要求は Sentinel を通るので、生成の間は Sentinel の記録が、生成しているエージェント 1 人につき 1 秒に最大 4 行増える（[sentinel-config.md の「記録」](sentinel-config.md#記録)）。

## ターンの終わり

- body は `{agent, turn_id, result?, reason?, seqs?, night?, context?}`（型は `TurnEndRequest`）。`turn_id` は前後に空白がない 1 行の文字列。`night` はコミットの印にもなる（下の「ターンの結果ときっかけ」）。`context` は [眠気の計算](backend.md#眠気) に使う。backend が `/memory` の作業ツリーの変わったものをコミットする合図である（[ADR-0006](adr/0006-memory-kept-compatible-without-checks-committed-outside.md)）。コミットの形は [backend.md](backend.md) の「`/memory` のコミット」にある。
- runner はこの要求の直前に、夜やサブエージェントのターンも含め、作業ツリーの共有権限をそろえる。変更か未修正があった場合はその件数だけを 1 行に残し、未修正があっても要求は送る（[Pod の仕様書](pod.md)、[ADR-0061](adr/0061-share-memory-worktree-access-before-turn-commits.md)）。
- backend はコミットを終えてから `204` で答える。コミットに失敗したら `500` で答える。backend のログには、Git の処理・分類した理由（権限拒否・インデックスへの追加失敗・インデックスのロックなど）と、その理由を示す診断の件数だけを残す。件数が不明なら `affected=unknown` とする。要求への応答は汎用のエラーのままで、ログにも応答にもパス・本文・Git の生の出力は載せない。本体の夜のターン（`night` あり）では backend がコミットの変更量も数える。数を取れなくても応答は変えず、runner に数は返さない。
- runner は、ターンの `turn_end` の途中経過の送信を試みてから、この口を呼ぶ。`turn_end` の送信に失敗した場合、個人ページのサブエージェントの状態は次の `turn_start` か `turn_end` まで更新されない。
- サブエージェントのターンの終わりにも、runner は `agent` をサブエージェントの名前にして送り、backend は同じくコミットする。サブエージェントが `/memory` に書いたものを、本体の次のターンを待たずに残すためである。本体のターンの途中の変更も一緒にコミットされる（[ADR-0022](adr/0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md) の「サブエージェントの途中経過とターンの終わり」）。
- 途中経過の `turn_end` と、ターンの結果の報告・記憶のコミットに使うこの口は別に置く。
- 本体の通常のターンに限り、`context: {tokens, context_window}` を報告する。`tokens` は畳み込みを適用して送ったコンテキストについて、モデルが最後に返した使用量（キャッシュ分を含む入力と出力の合計）。`context_window` はそのモデルの上限である。使用量が無いときや、使用量を得た後で compaction してまだ新しい使用量が無いときは、`context` を省く。
- backend は本体の通常のターンで `tokens` が 0 以上、`context_window` が正の安全な整数であることを確かめる。形が違えば `400` を返す。欄が無ければコンテキストを不明として扱い、ターンの終了はそのまま受ける。夜やサブエージェントのターンではこの欄を使わない。

### 夜の移動に伴う記憶の参照の修正をコミット

- `POST /v1/memory/repairs` の body は `{agent, paths, moves, night?}`（型は `MemoryRepairRequest`）。`agent` は `main` のみ。`paths` は runner が参照を直した Markdown ファイルのパス、`moves` は `{from, to}` の一覧で、連続した移動の `to` は最後の行き先を指す。どちらも空にはしない。
- パスは `/memory` からの相対パスで、大文字・小文字を問わず `paths` は `.md` で終わる。絶対パス、空の成分、`.`、`..`、`.git`（大文字小文字の違いを含む）、バックスラッシュ、NUL は受けない。形が違えば `400`。
- `night: {seq, turn_id}` には、その夜の制御の出来事の正の `seq` と、移動を行った整理係のターンの ID を渡す。整理係の `POST /v1/turns/end` の値と同じものを使う。週の棚卸しでは移動した方のターンを指定する。旧 runner が `night` を省くと今までどおり修正をコミットするが、UI ではその夜に結び付けない。
- runner は整理係のターンの終わりに `204` を受け取ってから参照を書き換え、変更したパスだけをこの口で別コミットにする。backend はコミットの完了後に `204`（コミット不要の場合も同じ）、失敗時は `500` を返す。この口はターンの終了や活動の記録を更新しない。

## ターンの結果ときっかけ

[ADR-0038](adr/0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) の活動の記録のために、runner はターンの終わりに次の欄を足す。どれも省いてよく、省いた要求も今までどおり受けてコミットする。形が違えば `400` で、コミットもしない。

| 欄 | 中身 |
| --- | --- |
| `result` | `done`（ふつうに終わった）・`failed`（失敗した）・`stopped`（runner が中断した）のどれか。省くと、記録ではそのターンの結果は「分からない」（`unknown`） |
| `reason` | 文字列。`failed` のときの理由の 1 行。`stopped` にも付けてよい。backend は 1 行目だけを、`RECORD_REASON_MAX`（500 文字）まで残す |
| `seqs` | 整数の並び。そのターンに渡した出来事の `seq` を、渡した順に、すべて（最初の入力も、steer と follow-up で途中に入ったものも）。backend は自分の列から `source`・`stream`・`summary` を引いて残す（先頭の `RECORD_TRIGGERS_MAX`（20）件と、全部の数）。知らない `seq` は落とす。夜の切り替えのターン、サブエージェントのターンは省く |
| `night` | `{seq, stage}`。夜の切り替えのターンだけ。`seq` はその夜の制御の出来事の `seq`、`stage` は `reflection`（振り返り）、`verifier`（照合係）、`curator`（整理係）のいずれか |

- `failed` は、ターンの実行が失敗で終わったもの（Pi の実行が例外を投げた、モデルの要求が失敗で終わったなど）である。理由の 1 行は、オーナーが記録の一覧で読む。
- `stopped` は、runner が自分で切ったもの: runner が止まるために中断した、走っているサブエージェントを `subagent_close` で閉じた、runner が立ち上がり直して切れたターンを終わらせた（サブエージェント）。失敗には数えない。
- どの場合を `failed` と `stopped` に分けるかの細部は runner が決める。迷うものは `failed` にする（失敗に気づけることを先にする）。
- 本体のターンが Pod ごと落ちて終わりを送れなかったときは送り直さない。backend は、同じエージェントの次のターンの `turn_start` を受けたとき、終わりの無い前のターンを `stopped` にする。
- 記録に残せなかったとき（backend の中の誤り）も、ターンの終わりは断らない。

### ツールの繰り返しでターンを終えるとき

> [ADR-0153](adr/0153-stop-tool-loops-for-marked-models.md) で決定。

[印の付いたモデル](#日中のシステムプロンプトの補強)で始めたターンでは、runner は次のように呼び出しを断る。

- `reply`・`dm`・`reply_to_agent` は同じ呼び出しが連続した 3 回目、それ以外は 5 回目に実行せず、理由を返す。その次も同じなら実行せずターンを終える。別の呼び出しが入れば連続は数え直す。
- 送信 3 種を合わせて 21 回目も断る。他の仕事を挟んでも、次に送信を試みたら実行せずターンを終える。新しい出来事をモデルに渡すと、連続も合計も数え直す。
- 日中は 199 回目の応答が確定したら、そのターンにはもう出来事を渡さない。待っている割り込みや続きも `seqs` と ack から外し、再配送を受ける。
- ターン全体でモデルの応答が 200 回に達したら、その応答のツールを一つも実行せずに終える。念押しや畳む前の問いかけへの応答も含む。

断っただけでは失敗にならない。歯止めでターンを終えたら、`stopped` ではなく `result: "failed"` とし、`reason` に上限の種類と回数を 1 行で残す。引数や本文は含めない。送信の念押しも畳む前の問いかけも追加しない。

- 日中は処理済みの出来事を `seqs` に載せ、ターンの終了を報告してから ack する。まだ待っている入力と作りかけの入力は `seqs` に載せず、ack もしない。[再配送](#出来事を取る)で受け取る。
- [サブエージェントの知らせ](#サブエージェントの知らせ)では `reason: "failed"` とし、`text` に同じ理由を入れる。サブエージェントは `waiting` に戻る。
- 夜はその段を `failed` として理由を残し、後の段を続ける。制御の出来事は従来どおり、セッションの切り替えとその報告が済んだら ack する。

## 使用量

runner は [ADR-0148](adr/0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md) の使用量を `POST /v1/usage` で知らせる。ターンの終わりの `context` とは別で、読み取り・保存・送信の成否をターンの終了、記憶のコミット、出来事の `ack` の条件にしない。

### どこから読むか

- runner は起動時に読み始め、以後は一定の間隔を空けて裏で同じ処理を繰り返す。対象は Pi のセッションの JSONL だけ。リンクをたどらない。大きなファイルも少しずつ読み、長い行の解析で会話の event loop を塞がない。
- ファイルごとに前回読み終えた位置から、改行で終わった行までを読む。位置が無ければ先頭から読む。これが過去の取り込みにもなる。壊れた行は飛ばす。読めないファイルは位置を進めずに飛ばし、ほかを続ける。
- 保存した位置がファイルの長さを超えるか、先頭以外で直前の 1 バイトが改行でなければ、そのファイルの末尾に位置を移し、件数だけをログに残す。Pi が古い版のセッションを書き直す途中で読むと、書き直した行を重複して数えることがある。
- `message` の `assistant` と `toolResult`、独立した `usage`、`compaction` の各行に残る `usage` を一度ずつ数える。失敗・中断や再試行前の返事も含む。使用量が無い行や値の不正な行は送らない。文脈の編集や `tokensBefore` は足さない。`memory-eval.ts` はメモリ上のセッションなので対象外。
- [日中の追加モデルループ](pod.md#日中の追加モデルループ) は本体の会話には入らない。新しい `assistant` と `toolResult` の使用量だけを、本体の独立した `usage` 行（`kind` はそれぞれ `penelope:day-loop` と `penelope:day-loop-tool`）として数える。道具の分はモデルを特定できないので `unknown` として報告する。
- 道具の中で呼んだモデル（codemode の分類器や画像生成など）は `toolResult` の `usage` だけを数える。使いみちはその行の場所と区間で決め、額は記録の 4 種を使う（すべてちょうど 0 なら `null`）。

| `purpose` | 判定（上から優先） |
| --- | --- |
| `compaction` | どのファイルでも `compaction` の行 |
| `sub_agent` | `subAgentDir` の名前ごとのディレクトリ |
| `night` | `sessionDir` の下の `verifier`・`curator` と、本体の振り返りの区間 |
| `turn` | それ以外の本体（`sessionDir` 直下）。振り返りの印の無い過去の分も含む |

本体では `Night.run` がセッションに残す `custom` 行（`customType: "penelope:night-reflection"`）の `data: true` から `false` までが振り返り。終了は `finally` で記す。切り替えに失敗して同じファイルが続いても、次の開始の印までは日中で、夜をやり直せば別の区間になる。閉じないまま runner が落ちた区間は、`memoryReads` と同じく次の印まで続く。

### 報告する値

通常の sandbox の認証で `{agent: "main", report_id, entries}`（`UsageReportRequest`）を送る。サブエージェントの分も runner がまとめる。`report_id` は報告ごとに一度だけ作る UUID（`isUuid`）。`entries` は次の欄だけを持つ `UsageSample` を 1〜100 件とする。

| 欄 | 値 |
| --- | --- |
| `ended_at` | 使用量を記録した行の外側の `timestamp`（RFC 3339、`isRfc3339Instant`）。要求の開始時刻や報告時刻ではない |
| `model` | `provider/model` または `unknown`。`unknown` はそのまま受ける。`provider/model` は最初の `/` の両側が空でなく、改行・制御文字・前後の空白は不可。全体で 512 UTF-16 コード単位まで。モデル欄の無い要約は直前の `model_change` か返事から取る。道具の結果などで記録からモデルを一つに特定できなければ `unknown` |
| `purpose` | 上の表の使いみち |
| `tokens` | `{input, output, cache_read, cache_write}`（`UsageKinds`）。各値は 0 以上の安全な整数で、和は正の安全な整数 |
| `usd` | 同じ 4 欄のドル額（0 以上の有限数）。単価なしは全体を `null` にする |

- Pi の `usage` と `usage.cost` の `input`・`output`・`cacheRead`・`cacheWrite` を写す。`reasoning` は出力の一部。額は丸めず、4 種ともちょうど 0 か内訳が無ければ `null`。OpenRouter などで `totalFromProvider` が真でも、請求額で上書きされた `cost.total` は使わない。
- `claude-bridge/<id>` だけは登録単価が 0 なので、行を読むときに `@earendil-works/pi-ai/providers/all` の `getBuiltinModels("anthropic").find(m => m.id === id)` で同梱のモデルを引く。同じ ID が無いか単価が 4 種とも 0 なら `null`。それ以外はそのモデルと `cost` ごと複製した `usage` を `@earendil-works/pi-ai` の `calculateCost` に渡し、4 種の額を使う。報告のモデル名、bridge の登録単価、Pi の記録は変えない。

### 読み取り位置と再送

1. 使用量のために永続 HOME に残すのは、ファイルごとの読み取り位置と送信中の報告 1 件だけ。次に読むバイト位置と一緒に、振り返りの区間の中かどうかと直前のモデルを残す。送る値が無い範囲は報告せず位置だけ進める。
2. 初回の送信前に、報告 ID・中身・受領後に進める位置を一緒に保存する。送るのは報告の欄だけで、位置や元の行は送らない。backend は[日計・計測開始後の累計・報告 ID を一緒に保存](backend.md#使用量)して `204` を返す。受領済みの ID が残っていれば日計にも累計にも加算しない。不正な要求は全体を `400` で断り、保存できなければ `500` を返す。
3. `204` なら位置を進めて報告を消す。この 2 つは一緒に確定する。`400` でも同様に進めて捨て、件数だけをログに残す。それ以外の失敗では間隔を空け、再起動後も同じ ID・同じ中身で送り直す。確定するまで次の報告は作らない。

会話の内容は送らず、使用量の状態にも残さない。ログは件数だけとし、ファイル名、行、エラーの原文、要求・応答の body は出さない。

## Claude の枠

[ADR-0150](adr/0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) の枠は、使用量の報告とは別に、通常の sandbox の認証で `POST /v1/claude-limits` に 1 枠ずつ送る。応答ごとに片方だけ届く場合もある。要求は次の 5 欄だけを持つ `ClaudeLimitReportRequest` とする。

| 欄 | 値 |
| --- | --- |
| `agent` | `main`。サブエージェントと夜の係の分も runner が本体として送る |
| `window` | `5h`（5 時間）または `7d`（週） |
| `observed_at` | runner が応答を観測した時刻。送信時刻ではない |
| `utilization` | 使用済みの割合（0 以上 1 以下の有限数）。百分率ではない |
| `reset_at` | その枠のリセット時刻。`observed_at` より後で、そこから枠の長さに 5 分を足した時間以内。時計のずれと秒の丸めを見込む |

- `packages/runner/src/pi.ts` の `openSession` で、bridge を読むときに runner の拡張を `extensionFactories` に加える。本体（振り返りを含む）・サブエージェント・照合係・整理係がここを通る。本体の `setup.extensions` だけに加えると、サブエージェントと夜の係では空の配列に替わる。記憶の評価用のセッションでは bridge を読まない。
- `pi-claude-bridge` が `rate_limit_event` の情報をヘッダに組み直して `onResponse` に渡し、Pi が `after_provider_response` を発する。イベント自体に provider はない。`ctx.model?.provider` が `claude-bridge` のときだけ、同じ応答の `anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}` の組を枠ごとに読む。`reset` は Unix 秒の正の安全な整数。両時刻は UTC の RFC 3339（`Z`）にして送る。
- runner は `utilization` の 0 以上 1 以下をそのまま送り、1 を超えて 1.5 以下なら枠を使い切った値として 1 に丸める。1.5 を超えたら単位が違うとみなして送らない。負数や有限でない値も送らない。丸めるのは runner だけで、backend は 0〜1 の範囲を外れた要求を断る。
- 空文字や数でない値を 0 として扱わない。一方が欠けた組、不正な組、期限切れの組は送らない。他の応答の値と組み合わせず、もう一つの枠の報告は妨げない。ヘッダ一式、アカウント ID、会話、鍵は送らず、ログにも残さない。
- backend も各欄と時刻の範囲を検査する。`observed_at` が受領時刻より未来の要求を含め、不正な要求は `400`、認証失敗は `401` とし、値を変えない。正しい要求には、以下の理由で無視したときも `204` を返す。
- 受領時刻が `reset_at` 以降なら無視する。それ以外は同じ `window` の `observed_at` だけで新旧を決める。時刻は瞬間で比べ、同時刻か古い報告は無視する。初回か、より新しい観測なら、`reset_at` が前回より早くても[使用率とリセット時刻](backend.md#使用量と-claude-の枠)を対で更新する。
- Pi は拡張の処理を待つので、拡張は送信の完了を待たずに戻る。送信には期限を設け、失敗を受け止めて捨てる。永続 HOME に残さず、再送しない。観測や送信ができなくても、モデルの応答処理、ターンの終了、記憶のコミット、出来事の受け取りと `ack` は続ける。

## 予約

- 予約は、cron の式か 1 回の時刻（RFC 3339）のどちらか一方と、理由（`reason`）を持つ。
- `POST /v1/schedules` の body は `{agent, reason, cron}` か `{agent, reason, at}`。応答は予約（`{id, agent, reason, cron か at}`）。
- `GET /v1/schedules?agent=` は `{schedules: [...]}`。`DELETE /v1/schedules/<id>` で消す。
- 時刻が来たら、backend が `source` が `cron` の出来事を列に入れる（[events.md](events.md) の「予約の出来事」）。1 回の予約は、出来事にしたら消える。

- cron の式は 5 欄（分・時・日・月・曜日）で、backend の設定の時間帯で読む。式か時刻が読めなければ `400`。
- 作ったら `201`、消したら `204`、消す予約が無ければ `404`。

## 日中のセッションに入る記憶

- セッションを開くとき、runner は `/memory` の `personality.md`、`always.md`、`handoff.md`、`PURPOSE.md` をこの順でシステムプロンプトに足す。無いファイルは省く。1 ファイルが `PENELOPE_PROMPT_FILE_MAX_BYTES` を超える場合は本文を入れず、パスとサイズを示す。

| runner の設定 | 既定 | 役目 |
| --- | ---: | --- |
| `PENELOPE_PROMPT_FILE_MAX_BYTES` | 65536 バイト | プロンプトに本文を入れる 1 ファイルの上限 |
| `PENELOPE_PROMPT_LAYER_TARGET_BYTES` | 16384 バイト | 毎回読む層の合計の目安。プロンプトへの採否やコミットの可否には使わない |
| `PENELOPE_NIGHT_CARRY_DAYS` | 7 日 | 未照合の日中のセッションを持ち越す日数（UTC、正の整数）。今回の日中のセッションは常に対象 |
| `PENELOPE_REVIEW_TOPIC_MAX_BYTES` | 100000 バイト | 本文まで見直すトピックの合計の目安（正の整数）。通常は週の棚卸しで使い、最優先の 1 ファイルが超えるときは単独で対象にする。`PENELOPE_MEMORY_TIDY=on` なら[毎晩の片付け](#片付けと棚卸し)の目安として整理係に渡す |

- `PURPOSE.md` は、配置ごとに何を知っているべきか、どの問いに答えられるべきかを書いた任意のファイルである。オーナーの同意を得て書く。知識は既存のトピックに書き、専用の階層は設けない。日中と夜の係に共通する記憶の説明では、変わりうる事実に時点と確認の根拠を添えることを伝える（[ADR-0049](adr/0049-grow-memory-around-an-instance-purpose.md)）。トピックは今わかっていることを残す場所で、何をいつ確かめたかの日ごとの記録は `diary/` に置く（[ADR-0059](adr/0059-keep-topics-current-and-review-large-topics-first.md)）。

## 最近の出来事と習慣

[ADR-0154](adr/0154-carry-recent-events-and-routines-into-the-main-session.md) の仕様。runner の `PENELOPE_RECENT_MEMORY` は `on` と `off` の二択。未指定は `off`、それ以外の値は設定エラーとする。`on` で要約の作成と展開の両方を有効にする。無効なら要約の段も結果の欄も増やさず、振り返り、照合係、本体のプロンプトにも文を足さない。作ったファイルは消さない。

### 期間とファイル

runner が sandbox の `TZ`（未指定は UTC）で日付を決める。`dayIn`（`packages/contract/src/time.ts`）で時刻を日付にしてから暦日で数える。24 時間ずつ引かない。

- 夜の仕事の「今日」は眠りを求めた時刻、つまり制御イベントの `occurred_at` の日。夜の途中で日付が変わっても、同じイベントをやり直しても動かさない。`Sleep.beginSleep`（`packages/backend/src/sleep.ts`）はこの時刻を毎回入れるが、`review_date` は棚卸しの夜にしか入れない。
- プロンプトの「今日」は本体のセッションを開く時刻の日。起床予定日でも、最後の日記の日でもない。開き直すときもその時点で選び直す。

| 欄の順と英語の見出し | `/memory/recent/` からの相対パス | 期間 | 目安 |
| --- | --- | --- | ---: |
| 1. Routines | `routines.md` | いつものこと | 800 字 |
| 2. Recent days | `days/YYYY-MM-DD.md` | 今日とその前の 6 日 | 各 400 字 |
| 3. Completed weeks | `weeks/YYYY-MM-DD.md` | 今日より前に日曜を終えた直近 4 週。ファイル名は月曜の日付 | 各 400 字 |
| 4. Earlier history | `history.md` | 直近 4 週より前の週をまとめた「これまで」 | 1,000 字 |

たとえば 2027-01-03（日）に眠りを求め、01-04（月）に開く場合、夜は 01-03 の日記までを扱う。開いたときの日の欄は 12-29 から 01-04、週の欄は 12-07、12-14、12-21、12-28 に始まる週。年をまたぐ最後の週も `weeks/2026-12-28.md` の 1 ファイルである。眠りを求めた日を基準にすると、この週はまだ終わっていない。ファイルがなければ次の夜に補い、開くときに古い週を繰り上げない。

### 日中の本体に渡す写し

`Runner.openMainSession`（`packages/runner/src/runner.ts`）で、従来の 4 ファイルに続けて表の順に入れる。日と週はそれぞれ新しい順。パス、週なら開始日と終了日を示し、本文は翻訳も要約もしない。空の欄は省く。「いつものこと」の本文があればその欄にだけ次の文を添える。

> These are your usual routines, not firsts or special occasions.

- `systemPrompt`（`packages/runner/src/prompts.ts`）の「4 ファイルだけ」という説明と、眠りの段の説明も有効時に合わせる。“At session start, your memory also includes available summaries of your routines, recent days, completed weeks and earlier history.” と説明する。眠りの説明には “After the curator finishes, the summarizer uses your diary to update your recent memories.” と加える。起動時の写しはターンごとに読み直さない。日中の編集後に最新の本文があるのはファイルの方である。
- 期間内の既存の通常ファイルだけを読む。リンクをたどらない。欠けた日や週は詰めず、読めないものだけを省く。1 ファイルが `PENELOPE_PROMPT_FILE_MAX_BYTES` を超えたら、従来と同じくパス、バイト数と上限だけを示す。
- 4 欄の本文の合計の目安は別に 16,384 バイト。超えても切らず、欄を落とさず、要約係に合計と目安を伝える。既存の `PROMPT_FILES`、`PENELOPE_PROMPT_LAYER_TARGET_BYTES`、整理係の超過判定には加えない。
- モデルの印によらず本体だけに入れる。振り返りはそのセッションを使う。サブエージェントと、別のセッションで動く夜の係には 4 欄を展開しない。

### 一晩の仕事

振り返りの目的に “A brief note about what went on as usual today helps your next session recognize your routines.”、照合係の書き漏らしに “Missing details include ordinary parts of daily life.” を加える。振り返りには、現在の現地時刻と、日付をまたいで眠るときも出来事が起きた日の日記に書くことを伝える。整理の後に要約係が続くことも伝える。

`Night.run`（`packages/runner/src/night.ts`）で、整理と参照の修正が済み、照合と整理の成否が決まってから計画する。照合が `done` でなければ段を `skipped` とし、要約の基準を進めない。整理の失敗だけでは見送らない。棚卸しの日程とは独立に、眠りのたびに次の順で行う。

1. 日は最大 7 件。直近 7 日のうち、日記があり要約がない日と、日記が変わった日を新しい順に選ぶ。余れば、以前作った日で日記が変わった分も新しい順に直す。同日に 2 回眠ったら追記などで内容が変わった場合だけ同じファイルを作り直す。
2. 週は直近 4 週の不足と変更を新しい順に最大 4 件。最初の夜の後は、それより前の不足と変更も新しい順に最大 2 件。古い週は日記のある限りさかのぼり、要約を残す。日も週も該当期間の**日記そのもの**を渡す。欠けた日は推測せず、日記が 1 日分もなければ作らない。後から日記が加われば対象になる。
3. 「いつものこと」は毎晩見直し、最大 1 件。最初は直近 7 日の日記から始める。以後は今の本文と今日の日記を照らし、直近 7 日に未処理の日記があれば併せて渡す。新しい材料がなければそのままにする。日記に出ないことを中止とみなさず、最後に確かめた日を残す。中止や変化が分かれば過去形にする。長く確かめられない習慣は外す。
4. 「これまで」は最初の夜には作らない。以後は最大 1 件。今の本文に、直近 4 週より前の週の要約で未反映または変更のあるものを新しい順に最大 4 週分、日付つきで渡す。古い週を新しい状態と取り違えず、残すべき過去の習慣もここで拾う。日記が変わって作り直しを待つ週は使わない。

最大は初回 12 ターン、以後 15 ターン。初回は要約を初めて計画した眠りの `seq` で決める。計画しただけで失敗した仕事も上限に数える。上限まで埋めるために同じものを作り直さない。材料は日記と表の要約だけで、会話、セッションの記録、`/sources`、トピックは使わない。

### 直しと再試行

runner は `current.json` の任意の `recentMemory` に初回の `seq` と、出力ごとに処理済みの材料の指紋、係が書いた本文の指紋、「直された」印を持つ。本文は保存しない。`memorySnapshot`（`packages/runner/src/night-memory.ts`）と同じく、相対パスと内容の SHA-256 で比べる。

- 出力がなければ不足。材料は追加・変更・削除を区別する。全て消えても本文を自動削除しない。
- 係の道具は、書く前の本文の指紋（なければ無し）と書く予定の本文の指紋を、公開前に未完了の仕事として保存する。保存できなければ公開しない。本文は同じディレクトリの一時ファイルに最後まで書いてから公開する。
- 未完了の仕事で、今の本文が書く予定の指紋と一致すれば公開済み、書く前の指紋と一致すれば未公開とみなす。書く前も今も本文がなければ未公開とする。どちらも日記が変わっていなくても元の材料から作り直す。「変更なし」では成功にしない。失敗した週は成功するまで「これまで」に渡さない。
- 今の本文がどちらの指紋とも違えば、オーナーか本人の直しとして印を付ける。未完了の仕事がなく、今の本文が係の最後の書き込みと違うか、既存の本文に係の指紋がないときも同じ。印はその後の更新が成功しても消さない。
- 仕事が成功したときだけ、読み始めた材料を処理済みにする。「変更なし」なら材料だけを進める。照合・整理の基準とは分ける。

印のない日と週は、日記が変わったら今の本文を使わず日記から作り直す。「いつものこと」と「これまで」、および印のある日と週は今の本文を起点にする。ただし失敗作は起点にせず、起点が必要なら Git から失敗前の本文を読む。書き込んで失敗する夜が続いても、途中で人の直しがなければ最初の失敗前の本文を使う。初めて作る場合は材料だけを使う。

印があり起点の本文がある出力には 4 欄とも毎回 “The current text has been corrected. It takes precedence over older accounts in the source material.” と添える。直しの後の日記にある新しい事実だけを反映する。

| 例 | 次の仕事 |
| --- | --- |
| 週の要約を書いた後にターンが失敗。日記は同じ | 同じ日記から作り直す。「変更なし」は失敗 |
| その間にオーナーが週の要約を編集 | 失敗作ではなく、直された本文を起点にする |
| 「これまで」の A を B に訂正し、係が新事実 C を追加。次に古い週の A が届く | B と C を残す |

### 係に渡す道具

- runner が出力パス、期間、材料のパス、分量の目安と目的を指定する。要約係には “Your summaries preserve how the days felt and words that stayed with the resident, as well as what happened.” と伝える。仕事ごとに新しい 1 ターンのセッションを開き、照合係・整理係と同じ夜のモデルと思考の深さを使う。`sessionDir/summarizer` の使用量は `night` に数える。
- `openSession`（`packages/runner/src/pi.ts`）の `fileOnly` で標準の道具を外す。`nightTools`（`packages/runner/src/night-tools.ts`）は出力先を限定しないのでそのまま渡さない。指定した材料と出力だけを読めるようにし、出力 1 ファイルだけに直接書ける道具を渡す。親を含むシンボリックリンク、複数のハードリンクを持つファイル、通常ファイルでないものは拒む。
- 道具は書く直前に出力先を確かめる。読み始めた本文と違う場合や、新規のはずのファイルが既にある場合は書き込みを断り、その仕事を失敗にする。オーナーの保存も未コミットの差があれば断る。起点の本文がない日・週と未完了の仕事の再試行には書き込みが要る。それ以外も、書き込みか「変更なし」の明示がなければ失敗とする。
- 専用の `recent/` は無効に戻しても整理対象にしない。照合・整理の変更一覧、見取り図とリンク、棚卸しのトピック、`INDEX.md` の収録対象、`repairMemoryReferences`（`packages/runner/src/memory-moves.ts`）の走査から外す。照合係と整理係の道具でも検索・一覧から外し、読み書き、移動元と移動先、削除を許さない。これは夜の係の範囲であり、本人の編集や通常のコミットを拒む規則ではない。

### 要約のターンと段の結果

- `POST /v1/turns/end` の `night.stage` に `summarizer` を足す。仕事ごとに `agent: "main"`、同じ夜の `seq`、別々の `turn_id` で知らせる。
- `POST /v1/sessions/rotated` の `stages` に任意の `summarizer: {result, reason?, turns}` を足す。`turns` は試みた順の `NightTurnReport` の配列（最大 15 件）。各件は `done` か `failed` で、中断も `failed` とする。ターンに至らない失敗は `turn_id` を省く。本文は段の結果や理由に含めない。
- 仕事がなければ `done` と空配列、照合による見送りは `skipped` と空配列。計画の失敗か 1 件でも仕事の失敗があれば `failed` と理由の 1 行、それ以外は `done`。残りの独立した仕事と新しいセッションの開始は試みる。知らせだけの再送、開始に失敗したときの渡し直しと ack は下の「セッションの切り替えの知らせ」と同じ。

## 主語と出所を残す

[ADR-0160](adr/0160-keep-who-did-or-said-what-in-memory.md) の仕様。目次の設定とは独立に適用する。

- 全配置の `MEMORY_SHAPE`（`packages/runner/src/prompts.ts`）に、文ごとに呼び名で主語を書き、初出で場所や所属を示すこと、伝聞の出所を残し、不明な人は推測しないことを英語で 1〜2 文足す。日中の本体とその振り返り、照合係、整理係に共通で、モデルの印にはよらない。照合係には原本の表示名で抜けと取り違えを直すよう伝える。
- 詳しい例は `assets/memory-seed/skills/memory/SKILL.md` に置く。たとえば日記ではその日の初出を「園芸部の田中さん」とし、以後は「田中さん」と書く。同じ呼び名の人がいれば所属を省かない。名前が分からなければ「園芸部の、名前の分からない人」とする。「みんな」は分かる範囲で人を挙げる。
- `PENELOPE_RECENT_MEMORY=on` のときだけ、要約係にも `identity.name` と `identity.owner` を渡す。日記の「どこの・誰」と伝聞の区別を保ち、不明な人を補わない。名簿や原本は渡さない。

### 直近の日と週を一度だけ作り直す

`summarizer.ts` の `plan` は材料が同じなら既存の出力を飛ばす。そこで `current.json` の `recentMemory` に、今回の書き方で処理を待つパスの配列 `subjectRefresh` を持つ。未設定と空を区別する。

1. 未設定なら、初めて要約を計画する夜に、その夜の暦で直近 7 日と終了した直近 4 週のうち日記のある出力パスを確定し、仕事の前に保存する。照合失敗や無効の夜には始めない。`firstSeq` や過去の材料の指紋はリセットしない。
2. 待っているパスは不足や材料の変更と同じ枠で一度だけ選ぶ。日と週の上限、順序、材料は[一晩の仕事](#一晩の仕事)のまま。再試行を待つ間に対象期間を過ぎても、古い日の残り枠や古い週の枠で拾う。未処理の週は「これまで」に使わない。
3. `runJob` で[直しと再試行](#直しと再試行)を先に判定する。直しの印がある本文は、書き方の変更だけが理由なら要約係に渡さず本文と印を保つ。今回初めて直しを検出した場合も同じ。日記の変更や未完了の書き込みもあるなら従来の直し優先と再試行の規則を使う。
4. 成功した分と直しをそのまま残した分を配列から外し、出力の状態と一緒に保存する。失敗分は残すが、材料の日記が全てなくなったパスは外す。空配列が完了の印で、同じ眠りの再送や無効化後の再開でも詰め直さない。古い週、習慣、「これまで」は書き方だけでは作り直さない。

## 目次と毎晩の整理

[ADR-0161](adr/0161-index-tidy-and-split-memory-at-night.md) の目次、片付け、分割をまとめて切り替える。runner の `PENELOPE_MEMORY_TIDY` は `on` と `off` の二択。未指定は `off`、それ以外は設定エラー。以下は `on` の場合に限り、[従来の整理](#セッションの切り替えの知らせ)と違う点を示す。`off` なら目次の展開や見取り図への追加はなく、プロンプトと棚卸しは従来どおり。作った目次は残る。

### 本体に渡す目次

`Runner.mainPrompt` で 4 ファイルと有効な要約の後に最上段の `/memory/INDEX.md` を原文で足す。通常ファイルが無ければ省き、`PENELOPE_PROMPT_FILE_MAX_BYTES` を超えればパスとバイト数だけを示す。`systemPrompt` と振り返り・整理係の `promptMemory` にもこの展開を説明する。振り返りは本体を開いたときの写しを使う。サブエージェントと夜の係には本文を足さない。

目次の目安は 1 枚 8,192 バイト。超えても上限内なら全文を入れる。`PROMPT_FILES` に足すと毎回読む層の合計と超過の記録も変わるので、別に読む。オーナーの編集と復元は[通常の記憶のまま](ui-api.md#整理係の記録と目次の編集)。

### 目次と見取り図

対象は `reviewTopics` と同じ範囲のトピック、`archive/` 内の Markdown、一番上の `INDEX.md`。そこから次の目次を除いたものを本文とする。`diary/`、`recent/` や毎回読む層はどちらにも入れない。

- 一番上は `INDEX.md`、下の目次は対象のディレクトリ内の `INDEX.md`。期間によらない名前の古い要約も `archive/INDEX.md` からたどれるようにする。
- `INDEX.md` 以外は、拡張子を除いた自分と同じ名前のサブフォルダ内のファイルへリンクし、かつ 15,000 バイト以下なら目次とする。たとえば `garden/tomato.md` へリンクする `garden.md` が該当する。15,000 バイトを超えればリンクがあっても本文として分割の候補にする。
- 目次はトピックの件数や片付けの本文の目安に数えない。分割の候補からも外す。小さなトピックが目次に数えられても整理係は読める。目次の行を下の目次に移すのは本文の分割とは別の仕事である。

`memory-map.ts` の `markdownShape` が拾うリンクを使う。`INDEX.md` を起点に、目次からの実在するファイルへのリンクをたどる。下の目次でだけたどり続け、同じパスは一度だけ数える。通常の本文同士の参照、ディレクトリ名だけのリンク、孤立した目次同士の循環は到達の根拠にしない。起点が無ければ到達はゼロ。起点以外の目次と本文で未到達のパス、目次と本文それぞれの目安を超えたパスとバイト数を見取り図に添える。リンク切れとは別に数える。

整理係には、目次だけで開くファイルを選べるよう、リンク、誰の何が今どうなっているか、本文にない言い換えを含む探す言葉を 1 ファイル 1 行で書くよう伝える。手本は見出し、下の目次への行、本文への 2 行からなる日本語の目次 1 枚。膨らんだら行を削らず、まとまりごと下の目次へ移して上には案内を 1 行残す。載っていないファイルが多ければ数夜に分けてよい。

`repairMemoryReferences` は `INDEX.md` と下の目次も含め、移動に伴う参照を従来どおり直す。見取り図の結果でコミットを断らない。

### 片付けと棚卸し

- 日次の整理、棚卸しなら中身のターンで、整理係が見取り図、目次、今日の日記から読むトピックを選ぶ。目安は既存の `PENELOPE_REVIEW_TOPIC_MAX_BYTES`（既定 100,000 バイト）。しばらく見直していないものも混ぜるよう伝える。runner は `reviewTopics` の順番で割り当てず、読める範囲も制限しない。
- 整理係は本文を読んで残す、直す、まとめる、`archive/` に移す、消すを決める。参照回数は存否の根拠にしない。好み、約束、未解決のことは残す。予定や期限を外す条件は変えない。終わった話題はファイルごと `archive/` に移し、目次からたどれるようにしてよい。月・四半期・年でない名前のものも内容ごとにまとめてよい。最後の応答にどこをなぜ見たかを 1 行書く。本文の引用は要らない。
- 棚卸しでは中身のターンが片付けと週の日記、古い要約を扱い、構成のターンが取り直した見取り図で全体の構成と目次を見直す。`reviewStructureInput` では本文の分割を求めない。通常の夜は日次で目次も直す。

`Night.run` は `current.json` の `lastBodyReads` に `[パス, 日付]` の組を保存し、見取り図の本文の行の末尾に日付を添える。記録がなければ `null`。`off` の棚卸しで対象に選んだ日を記録する `lastTopicReviews` とは別に持つ。日次、中身、構成のいずれかで整理係の `read` がトピックか `archive/` 内の Markdown の本文を返したら、眠りを求めた `occurred_at` の現地日をその時点のパスに記録する。目次かどうかは見取り図を作るときに判定し、目次の行には日付を出さない。部分読みも含め、編集やターンの成否は問わない。これは読んだ事実で、精読を保証しない。

`night-tools.ts` の `fileTools` は `read` と `grep` で同じ `lines` を通る。既存の評価用 `onRead` ではなく、`read` の結果が返るところで拾う。検索、一覧、分割、日中の参照は数えない。整理係の `move` が成功した時点で見直し日を移動先に引き継ぎ、`remove` が成功した時点で消す。移動元と同じ名前で作り直したファイルを読んでも、移動先の日付は変えない。整理の後に存在しないパスの記録も除く。

### 分割する本文と置き場

`Night.run` は照合の成否によらず、その後の日次または棚卸しの前に分割する。毎回読む層の縮小は日次または中身のターンに任せる。

- 15,000 バイトを超える本文から一晩分を一度に最大 3 件選ぶ。未試行のものを優先し、試したものは最後に試した日が古い順にする。同順位なら大きい順、さらに同じならパス順とする。
- `current.json` の `splitAttempts` に `[パス, {date, result, bytes}]` の組を残す。最後に試した現地日、結果（分けなかった `kept`／失敗 `failed`）、その時のバイト数である。失敗は次の夜から候補に戻す。分けなかったものは前回より 15,000 バイト以上増えるまで候補から外す。分割済み・削除済みの行は除く。整理係の `move` が成功した時点で記録を移動先に引き継ぎ、`remove` が成功した時点で消す。同じパスに作り直したファイルには引き継がない。
- `garden.md` の子は `garden/tomato.md` のように同名のサブフォルダに足す。既存の名前は避ける。子の置き場が記憶の直下の `diary/`、`archive/`、`goals/`、`skills/`、`agents/`、`extensions/`、`recent/`、`avatar/` または任意の階層の `.git/` になる親は候補から外す。

### 分割した要約をまとめるとき

`planArchive` は月と四半期のファイル名で従来どおり時期と行き先を決める。まとめ元にもまとめ先にも、見取り図の目次と本文の分類や 15,000 バイトの目安は使わない。

- まとめ元には月報・四半期報そのものを必ず含める。そこから同名のサブフォルダ内の Markdown への明示的なリンクだけを再帰的にたどり、各パスを一度だけ加える。たとえば `archive/2026-09.md` が 15,001 バイトでも、リンク先の `archive/2026-09/fruit.md` を含める。同じフォルダに残った未リンクの子は含めない。
- 整理係には親も子も読み、親にしかない内容を残し、子と重なる要点だけを二重に要約しないよう伝える。まとめ先が分割済みなら、親の要点とリンクを保ち、該当する子に内容を反映する。
- 年はそれ以上まとめない。期間名でない独立した要約は時期を推測せず、目次と分割の対象にだけ加える。

### 分割の道具と失敗

夜のモデルで 1 件ごとに独立した 1 ターンを開き、見出しと開始行の一覧を渡す。分割用の `read` は元の本文だけを行番号付きで返す。整理係は必要な所を読み、意味のまとまりで分けるなら `split` を、一つの話題なので分けないなら `keep` を呼ぶ。このほかの道具は渡さない。

`split` には整理係が書いた親の要点と目次、切れ目の並びを渡す。`parent` に親の全文、`cuts` に切れ目の配列を入れる。切れ目は開始行 `start` と子のファイル名 `child` の組で、1 行目から開始行の昇順に指定する。次の切れ目の直前まで、最後は末尾までをその子に写す。同じ子を何度指定してもよく、離れた節を元の順で集められる。本文は再生成させない。

- `split` は公開前に切れ目と子の名前を確かめる。子は同名フォルダ直下の `INDEX.md` 以外の新規 Markdown に限り、範囲外のパス、リンク経由の操作、既存の子の上書きを拒む。目次の文面は検査しないが、親の Markdown リンクが作る子の全てを指すことは `markdownShape` で確かめる。足りなければ子の名前を返す。公開前の指定の誤りは同じターンで直して呼び直せる。
- `split` は 1 回の呼び出しで検査から公開まで済ませる。子を全て新規作成し、元が変わっていないことを確かめて一時ファイルから元を置き換える。公開を始めた後の失敗と、`split` か `keep` の成功の後は、同じターンでは答え直せない。夜の間、本体は眠っていて `/memory` に書き込まず、[オーナーの保存](ui-api.md#記憶)は既存ファイルに限り、対象に未コミットの差があれば断る。
- 子を書く際に `split` が `memoryLink` で相対パスを子の場所に合わせる。`move` 後の修正には頼らない。参照式のリンクは定義と別の子に分かれると切れる。別の子に移った見出しへのリンクも自動では直さない。同じ夜の日次または棚卸しの中身で整理係が直せる。
- 途中の失敗では今回作った子と一時ファイルだけを消す。一時ファイルには親と同じ階層の `.<親のファイル名>.split.tmp` を予約し、残っていれば次の分割前に消す。置き換え前に停止しても元は残り、余った子は見取り図の未到達ファイルとして整理係が片付ける。

### 分割の結果

分割の各ターンも `night.stage` は `curator`。分割を試みた夜だけ、`POST /v1/sessions/rotated` の `stages.curator.splits` に実行順の `NightTurnReport` を 1〜3 件添える。分割か「分けない」の呼び出しが成功すれば、その後の応答が失敗してもその件は `done`、それ以外は `failed`。開始できなかった失敗以外は、他の分割や日次、中身、構成と重複しない `turn_id` を付ける。`curator.turn_id` と `review` は日次または棚卸しの従来のターンを指す。

分割に失敗しても残りを試す。失敗は `splits` の各件に残し、[夜の失敗](backend.md#分割と片付けの記録)に数える。`curator.result`、整理の差分基準、棚卸しの成功日は従来どおり日次または棚卸しの成否だけで決める。

## 眠りを求める

`POST /v1/sleep` の body は `{agent: "main", wake_at}`（`SleepRequest`）。`wake_at` は未来の RFC 3339 の時刻。形が違う場合、過去または現在の時刻、サブエージェントの名乗りは `400`。切り替えが済んでまだ寝ていれば `409`。本体が[止まっている](backend.md#停止)なら `409` で、眠りを始めない。

成功は `200` と `{wake_at, duration_seconds, clamped}`（`SleepResponse`）。`wake_at` は受け付けた時刻を配置の時間帯に直した RFC 3339 の値。`duration_seconds` は今回の要求からその時刻までの秒数（端数は切り上げ）。最初に眠りを求めた時刻からの最長時間に合わせて早めた場合、`clamped` は `true`。本体か安全網が求めた眠りでは、寝つく間に本体がもう一度求めると、起きる時刻だけを置き直し、切り替えは増やさない。runner は道具 `sleep` の答えに `wake_at` を埋め込むとき、自身の時間帯で表し直す。

[オーナーが寝かせた](backend.md#オーナーが寝かせる)場合、寝つく間の本体の `POST /v1/sleep` は `409` で断り、起床予定を変えない。オーナーとして寝かせる[取り込み口の操作](events.md#receivers-のプラグイン用の口)は sandbox から呼べない。

runner は本体にだけ `sleep` ツールを渡す。ツールは受け付けた時刻と、そこまでの長さを返す。切り替えは今のターンを終えてから始まる。眠りの間の配送は [出来事を渡す条件](events.md#いつ渡すか) に従う。切り替えが済めばオーナーは [UI API](ui-api.md#今の様子) から予定より早く起こせる。sandbox 向けに起こす操作はない。

## 気分を決める

`POST /v1/mood` の body は `{agent: "main", mood, face}`（`MoodRequest`）。sandbox の通常の認証が必要である。`mood` は Unicode コードポイントで最大 160 文字の 1 行のプレーンテキスト。前後の空白を除いて保存する。空白だけの文、改行、NUL、不正な Unicode、または本体以外の名乗りは `400`。失敗しても保存済みの気分は変わらない。

`face` は気分の顔（[ADR-0093](adr/0093-add-a-face-to-the-mood.md)）で、`neutral`・`happy`・`laughing`・`surprised`・`thinking`・`worried`・`sad`・`sleepy`・`angry` のどれかである。`face` の省略や知らない語は `400`。

成功は `204`。runner は本体だけに `mood` ツールを渡す。ツールは `mood` と `face` の両方を必須の引数として取る。呼び出すと、次のターンを待たずに保存済みの気分と顔を置き換える。

## たんすとポーズの案

エージェントの CLI [`wardrobe`](wardrobe.md#cli-wardrobe) と[描き手](wardrobe.md#描き手)が呼ぶ。backend が 1 件ずつ SQLite に確定してから答える（[ADR-0120](adr/0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)、[backend.md の「たんすとポーズの案の置き場」](backend.md#たんすとポーズの案の置き場)）。どの口も `agent` は `main` だけである。項目の形と上限は [wardrobe.md](wardrobe.md#たんすとポーズの案の中身) にある。

| 口 | body | 成功 |
| --- | --- | --- |
| `GET /v1/wardrobe?agent=main` | なし | `200`、`WardrobeResponse` |
| `POST /v1/wardrobe/outfits` | `OutfitAddRequest` | `201`、足した服（`Sampled<Outfit>`） |
| `PUT /v1/wardrobe/outfits/<id>` | `OutfitEditRequest` | `200`、直した服（`Sampled<Outfit>`） |
| `DELETE /v1/wardrobe/outfits/<id>?agent=main` | なし | `204`。無い服でも `204` |
| `PUT /v1/wardrobe/wearing` | `WearRequest` | `200`、`{wearing: {id, name}}` |
| `POST /v1/wardrobe/poses` | `PoseAddRequest` | `201`、足したポーズ（`Sampled<Pose>`） |
| `PUT /v1/wardrobe/poses/<id>` | `PoseEditRequest` | `200`、直したポーズ（`Sampled<Pose>`） |
| `DELETE /v1/wardrobe/poses/<id>?agent=main` | なし | `204`。無いポーズでも `204` |
| `PUT /v1/wardrobe/samples/outfits/<id>`・`PUT /v1/wardrobe/samples/poses/<id>` | `WardrobeSampleRequest` | `204` |

- `WardrobeResponse` は `{avatar_revision, figure_revision, wearing, outfits, poses}`。`outfits` と `poses` の 1 件は、項目に、見本が在るかの `sample` を足したものである。`avatar_revision` は描画の版（[backend.md の「いまの服」](backend.md#いまの服)）、`figure_revision` は体の線と描画の既定を読んだ記憶の確定済み `avatar/` の Git ツリー ID で、どちらも同じ読み取りの組である。決まった姿（確定済みの `appearance.yaml`）が無いか、たんすをまだ取り込んでいなければ `{avatar_revision: null, figure_revision: null, wearing: null, outfits: [], poses: []}`。
- `OutfitAddRequest` は `{agent, name, prompt, id?, wear?}`。`PoseAddRequest` は `{agent, name, prompt, id?, moods?, faceless?, full_only?, named?, shape?}`。`id` を省くと backend が付ける。足した項目の `by` は `self` である。`wear: true` は、足した服をそのままいまの服にする。服が 1 着も無いたんすに足した最初の服は、`wear` が無くてもいまの服になる。
- `OutfitEditRequest` は `{agent, name, prompt}`、`PoseEditRequest` は `{agent, name, prompt, moods?, faceless?, full_only?, named?, shape?}` で、項目の中身の全部を置き換える。省いた印は既定（[wardrobe.md の「ポーズ」](wardrobe.md#ポーズ)）になる。ID と `by`・`from` は変えない。描画入力（服の `prompt`、ポーズの `prompt`・`moods`・`faceless`・`full_only`・`shape`）が変われば見本を捨てる。いまの服を直しても着替えにはしない。
- 直す口に `agent` だけを送ると書き込まない。たんすを使えないときはその理由を返し、使えるときは `400`（`invalid-request`）を返す。CLI は一覧の `avatar_revision` が `null` のときに、この方法で理由を確かめる。
- すでに同じ値である着替え（いまの服への `wear`）と、中身が変わらない直しは、何も書かずに `200` を返す。
- 見本を置く口は、描き手が描いた見本を、その項目の見本にする。body は `{agent, data, digest}` で、`data` は Base64 の WebP（512 KiB 以下、長辺 768 px 以下）、`digest` は描いた項目の描画入力の指紋（服は `StandingSource.outfit`、ポーズは `StandingSource.pose` と同じ値）である。すでに見本が在れば書かずに `204` を返す。項目の今の指紋と `digest` が違えば、書かずに `409`（`stale-source`）を返す。

断る場合は `{error}` で、次のとおりである。どの場合も何も書かない。

| HTTP | `error` | 場合 |
| --- | --- | --- |
| `400` | `invalid-request` | 形が違う（ID の形、長さ、知らない表情、`faceless` と `moods` の両方、WebP でない見本、指紋の形）。`agent` が `main` でない |
| `404` | `not-found` | 着替える先、直す先、見本を置く先の項目が無い |
| `409` | `exists` | 足す ID がすでに在る |
| `409` | `outfit-worn` | いまの服を消そうとした |
| `409` | `full` | 服、ポーズ、指名できるポーズの上限に達している（直して指名できるポーズが上限を超える場合を含む） |
| `409` | `no-figure` | 記憶の確定済みの `/memory/avatar/appearance.yaml` が無い（決まった姿を持たない） |
| `409` | `stale-source` | 見本の `digest` が、項目の今の描画入力と合わない |
| `409` | `wardrobe-dirty` | 記憶からまだ取り込めていない。記憶のたんすのファイルに確定していない手編集がある（[backend.md の「記憶からたんすを移す」](backend.md#記憶からたんすを移す)） |
| `409` | `wardrobe-unreadable` | 記憶からまだ取り込めていない。記憶の `wardrobe.yaml` か `poses.yaml` が読めない形になっている |
| `500` | — | 書けなかった。何も変わっていない |

## 描き手

[描き手](wardrobe.md#描き手)（[ADR-0096](adr/0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)）が backend の側の変化を待ち、試し描きを返す口である。在庫と注文は[家の口](house/agents.md#立ち絵の在庫)で扱い、backend はどちらも持たない。描き手は家の在庫 GET から注文を読み、同じ描画の版の材料から注文の服とポーズの入力を取る。注文の描画結果と進捗は家へ送る。

- `GET /v1/drawer/work?agent=main&after=<rev>&wait=<秒>` は `200` と `DrawerWork`（`{rev, avatar_revision, mood_face, trials}`）を返す。`rev` は、気分の顔、描画の版、試し描きの頼みが変わるたびに増える整数で、backend のメモリに持つ。`after` が今の `rev` と同じなら、変わるまで `wait` 秒（上限 60）待ち、変わらなければ今の値を返す。`after` を省くか、今の `rev` と違えば、すぐ返す。backend が再起動して `rev` が小さくなっても、描き手はすぐに今の値を受け取る。
- `avatar_revision` は status と同じ描画の版。描き手は、これが持っている材料の版と違えば、`GET /v1/wardrobe?agent=main` で材料を読み直し、その答えの `avatar_revision` と `figure_revision` の組をそのまま採る。`mood_face` は保存済みの気分の顔で、無ければ `null`。描き手は `null` を `neutral` として描く。
- `trials` は、済んでいない試し描きの頼み（`TrialOrder`）である。1 件は `{id, kind, outfit_prompt, sketch, source}` で、`kind` が `pose` ならポーズの案の試し描き（`outfit` に依頼時のいまの服の `{id, name}` も持つ）、`outfit` なら服の案の試し描きである。`outfit_prompt` は描く服のタグ、`sketch` は描くポーズ（`PoseSketch`。服の案では見本の立ち方 `standing, facing viewer, arms at sides`）、`source` は依頼時の描画入力の指紋である。描き手は、自分の材料ではなく頼みの `outfit_prompt` と `sketch` で描き、体の線と描画の既定だけを材料から取る。描く顔には `source.face` を使い、`mood_face` を使わない。今は多くても 1 件である。服の案の試し描きは、いまの服が無くても頼め、描き手は体の線と描画の既定だけを材料から取って描く。
- `PUT /v1/drawer/trials/<id>` の body は `TrialReport`。`{agent, state: "drawing"}` は描き始めたこと、`{agent, state: "failed"}` は描き直しの上限まで通らなかったこと、`{agent, state: "unavailable"}` は描画先か切り抜きが利用不能、`{agent, state: "stale"}` は依頼時の入力が揃わないことを知らせる。
- 描けたら `{agent, state: "done", seconds, source, sample, full_only, images}` を送る。`seconds` は頼みを受けてから描けるまでの秒、`source` は実際に使った描画入力、`sample` は見本にする Base64 の WebP（512 KiB 以下）。`images` は Base64 の透過 WebP（1 枚 8 MiB 以下、各辺 2,048 px 以下）で、`full_only` が `true` なら `full` だけ、`false` なら `full`・`knee`・`bust` である。
- この報告口だけ JSON の本文上限を 34 MiB とする。3 枚で最大 24 MiB、見本 512 KiB を Base64 にしても収まる。超過は `413`。ほかの口の上限 16 MiB は変えない。
- 成功は `204`。取り消された頼みと知らない `<id>` は `404` で、描き手は結果を捨てる。依頼の入力と照合が外れたか、体の線・描画の既定が依頼時から変わったら、結果を保存せず、依頼を `stale` にして `409`（`stale-source`）を返す。ポーズの案の試し描きでは、いまの服が依頼時と違うか、その服の描画入力が変わった場合も同じである。形が違えば `400`。

## セッションの切り替えの知らせ

- 夜の切り替え（制御の出来事、[events.md](events.md) の「制御の出来事」）の手順を 1 回回し終えたら、runner が送る。body は `{agent, seq?, stages?, memory_reads?}`（型は `SessionRotatedRequest`）。`agent` は `main` だけで、ほかは `400`。
- 新しいセッションが動き出したという知らせで、backend はその時点までの未完了の眠りを切り替え済みにし、対応する制御の出来事を ack する。runner も成功した知らせの後で制御の出来事を ack する。知らせが失敗したら ack せず、渡し直されたときに送り直す。
- `seq` はその夜の制御の出来事の `seq`、`stages` は段ごとの結果 `{reflection, verifier, curator, session}` で、1 つの段は `{result, reason?, turn_id?}`（型は `NightTurnReport`。`session` は `turn_id` の無い `NightStage`）である（[ADR-0038](adr/0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)）。
  - `result` は `done`（済んだ）・`failed`（失敗した）・`skipped`（行われなかった）。`reason` は `failed` のときの理由の 1 行。
  - `reflection`、`verifier`、`curator` は対応するターンの結果を渡す。ターンを始められなかった場合や、runner の停止でターンを中断した場合も、その段は `failed` にする。`verifier` の無い旧 runner からの通知は、`verifier` を `skipped` として受ける。
  - `reflection`、`verifier`、`curator` はターンの終わりを知らせたときの `turn_id` を付ける。ターンに至らなければ省く。古い runner が省いても受け付ける。付けるときは空でない文字列とする。backend は同じ `seq` と段のターンに一致した場合だけ、そこで計測した記憶の変更量を段の記録に加える。
  - `session` は、新しいセッションを開いて動かし始めたら `done`。開けなかったら `failed`。
  - 古い未照合の記録を対象から外したときだけ、`stages.verifier.dropped_records` に件数（正の整数）を付ける。
  - 整理係の日次または中身のターンに渡す毎回読む層のサイズが目安を超えたときだけ、`stages.curator.always_read_over_target` に `{total_bytes, target_bytes}` を付ける。どちらも正の整数で、合計が目安より大きい。いずれも注意事項であり、段の成否は変えない。
  - 新しいセッションに切り替えられなかったときも、各段を試みた結果の `stages` を送る。そのときは ack しないので、制御の出来事がもう一度渡り、手順を振り返りから回し直して、また送る。backend は同じ `seq` の後の知らせで記録を置き換える。
  - 同じ `seq` がもう一度渡って手順を回さずに知らせだけを送り直すときは、`stages` を省いて `{agent, seq}` を送ってよい。backend は前に受けた段の結果を残す。
  - `stages` は `seq` と一緒にだけ送る。`seq` の無い `stages`、形の違う `stages` は `400`。
  - どちらも無い知らせ（この欄の無い runner）は、新しいセッションに切り替えたが段の結果は分からない夜として記録される。
- いずれかの段が `failed` なら、その後の段が済んでいても、その夜を失敗として記録する。
- runner は、新しいセッションに切り替えたときに、その制御の出来事の `seq` をセッションの記録の場所に残す。同じ `seq` がもう一度渡されたら、手順は回さずに知らせと ack だけを送り直す。新しいセッションに切り替える前に止まったときは、もう一度渡された出来事で、振り返りからやり直す。

- runner は日中のセッションで振り返りを行い、照合係と整理係を新しい Pi セッションで動かす。照合係は 1 ターン、整理係は通常 1 ターン、制御の出来事に `review_date` があれば日次の整理に代えて中身、構成の順に 2 ターンを行う。棚卸しではターンごとに新しいセッションを開く。どちらかが失敗しても次のターンや段を試みる。記憶の変更は巻き戻さず、ターンの終わりの知らせでコミットする。
- 棚卸しも `stages.curator` は 1 件とする。両方済めば `done`、それ以外は `failed` で、異なる失敗理由が複数あれば `; ` でつなぐ。`turn_id` は構成のターン、ターンに至らなければ中身のターンの ID とする。この欄は旧版との互換性のために残す。棚卸しではさらに `stages.curator.review: {content, structure}` を付け、それぞれの `NightTurnReport` を送る。両方を試みた結果を持ち、ターンを開始できなかった方も `turn_id` の無い失敗として送る。
- 整理係のターンで `move` が成功したら、runner はターンのコミット後、記憶の Markdown リンクと `personality.md`・`always.md`・`handoff.md`・`PURPOSE.md`・`INDEX.md` のパス表記を直す（[ADR-0052](adr/0052-repair-memory-references-after-nightly-moves.md)）。現在の場所からたどれるリンク、URL、ページ内のリンク、対応が不明な参照はそのままにする。移動した Markdown 内の相対リンクは、必要なら元の場所を基準に解決し、移動後の場所からの相対パスに直す。リンク外では `/memory/`、`./`、または接頭辞なしのパス全体だけを置き換え、他のパスの一部に当たる文字列は変えない。
- 参照の修正と別コミットは、次の整理ターンの見取り図や夜の差分の基準を取る前に試みる。失敗は runner のログに残して夜を進め、新しいセッションには移動一覧を渡さない。
- 照合係には日中の未折り畳みの記録、セッション開始以降に更新されたサブエージェントの記録、`/sources` の場所と、セッションの開始から夜の切り替えの開始までの時刻を渡す。今回と未照合分の時刻は、照合係の入力では runner の時間帯で示す。原文のファイル名は backend が出来事を受けた日付（backend の時間帯）なので、午前 4 時の切り替えや、夜を逃した後は複数の日付にまたがる。セッション中の出来事が指している原文や添付も読める。日次の整理係には照合後の変更一覧、記憶全体のバイト数と見取り図を渡す。振り返りの開始前と照合後に、毎回読む層のファイルのうち存在するもののバイト数を計り、各ファイルの大きさ・合計・目安をそれぞれ振り返りと整理係に伝える。合計が目安を超えていれば、日次または中身のターンの入力の冒頭で、まず層を縮め、細部をトピックに移してリンクを残すよう伝える。
- 日次の整理と棚卸しの中身の見直しでは、トピックに溜まった日ごとの確認記録を `archive/` に要約し、トピックから外す。過ぎた予定や期限も、オーナーの言葉や記録で片が付いたと分かるものだけを同じように扱う。未確認の予定・期限、先の予定、日付の後も効く情報はトピックに残す（[ADR-0059](adr/0059-keep-topics-current-and-review-large-topics-first.md)）。
- 棚卸しの中身のターンには、全体の見取り図、本文の対象とするトピックのパス、予定日を含む直近 7 日分の `diary/YYYY-MM-DD.md` の一覧を渡す。トピックに数えるのは Markdown ファイルで、毎回読む層・`INDEX.md`・`diary/`・`archive/`・`goals/`・`skills/`・`agents/`・`extensions/` は除く。合計が予算内なら全トピック、超える場合は棚卸しの対象にまだ入っていないもの、次に最後に対象に入った日が古いものを優先する。同じ日（まだ対象に入っていないもの同士を含む）では大きい順、大きさも同じならパス順とし、残りの予算に収まらないファイルは飛ばす。ただし最優先の 1 ファイルが予算を超えるときは、そのファイルだけを対象にする。本文の範囲は読み書きを強制する制限ではない。
- 中身のターンが成功したら、編集の有無によらず、対象パスと予定日を `current.json` の `lastTopicReviews` に保存する。中身のターンが失敗した場合は対象の日付を進めない。存在しなくなったパスは落とし、整理係の `move` で動いたファイルの日付は移動先に引き継ぐ。この日付は、見取り図の「最後に夜の係が書いた日」や、棚卸しの両ターンの成功を要する整理の差分基準とは別に持つ。
- 中身のターンでは `archive/` の古い要約のまとめ先と元のファイルを計画し、新しい要約の行き先 `archive/YYYY-MM.md` とともに渡す。日記の週と archive の年月は `review_date` の現地日付で数える。四半期の最終月から 3 か月後の月（例: 7〜9 月分は 12 月）から月の要約を `archive/YYYY-Qn.md` に、翌年 10 月から前年の四半期と残っている月の要約を `archive/YYYY.md` にまとめる。年へのまとめを優先し、形式外のファイルや `diary/` は対象にしない。要約は整理係に任せ、計画はコミットの検査に使わない。
- 構成のターンには中身のターンの後に取り直した全体の見取り図と、`INDEX.md`、存在すれば `PURPOSE.md` の問いの節の場所を渡す。目的に沿って知識を探しやすい構成かを考え、統合・分割・移動・索引・リンクを見直す。`PURPOSE.md` が無い場合は現在の知識を探しやすくすることを目的とする。
- 照合に失敗したら、日中とサブエージェントの記録のパス、および原文を探すための時刻の範囲を `current.json` に残す。次の夜は未照合分も照合係に渡し、同じ読み取り専用の道具で読める。照合が成功すれば持ち越しを解消する。切り替えを試みた日の UTC 日付が設定の日数より古い持ち越し分は対象から外し、その件数を runner のログと活動の記録に残す。原本は削除しない。
- `PURPOSE.md` があれば、照合係と整理係にそのパスを知識の基準として伝える。あわせて、長く続く目標のファイルのパスを列挙し、`## なぜ` の節だけを今の重点の手がかりとする。`今の様子` や `goals/today.md` はこの手がかりに含めない。照合係は原本と照らしてその日の書き漏らしも拾い、整理係は必要な知識が見つかり、今の状態を答えられる構成にする。`PURPOSE.md` が無ければ目的に関する資料は追加しない（[ADR-0050](adr/0050-organize-memory-with-a-map-and-a-weekly-review.md)）。
- 記憶の書き方を示す `/memory/skills/memory/SKILL.md` があれば、夜の係に場所を伝える。知識の基準、目標、記憶の skill は自動で本文を取り込まず、夜の係が既存のファイル操作で読む。
- 変更一覧は、照合・整理それぞれの基準と段の開始前の記憶を比較し、追加・内容の変更・削除があったパスを渡す。基準は通常ファイルの相対パス・内容のハッシュ・バイト数で、`.git`、リンク、特殊ファイルは集計しない。照合が成功した夜の基準は、整理を試みた後の記憶とする。整理の成否によらず、前の夜の整理による変更を日中の変更と区別するためである。整理の基準は、整理が成功した直後の記憶とする。棚卸しでは 2 ターンとも成功した場合だけ進める。基準は新しいセッションを開く前に `current.json` に保存し、失敗した段の基準は据え置く。基準が無い段にはそのことと現在のパス一覧を渡す（[ADR-0051](adr/0051-carry-unfinished-night-work-forward.md)）。
- 見取り図はディレクトリごとにまとめた 1 ファイル 1 行で、`.git` とシンボリックリンクを除く全ファイルを載せる。本文は入れない。Markdown の各見出しから次の見出しの手前までの行数、他のファイルからのリンク数、存在しないリンク先、たどれる記憶内のリンク先を示す。対象は記憶内の Markdown リンクと画像参照のファイル部分（アンカーの存在は調べない）。見出し名は最大 80 字に縮めるが、ファイルの件数は制限しない。
- 変更日は `.git` の現在の履歴から得るコミット日（改名前のパスはたどらない）。照合係・整理係の最終書き込みは `Night-stage` の印があるコミットから拾うので、印の導入より前の書き手は不明のままとする。どちらも配置の時間帯（sandbox の `TZ`）の日付で示す（[ADR-0112](adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)）。履歴が得られなくても見取り図自体は渡す。
- 毎晩、振り返り前に日中の本体セッションの未折り畳みの記録を調べる。成功した `read` の対象、`grep`・`find` の出力、および `bash` のコマンドに現れる実在の記憶ファイル（絶対パス、`~/` または作業ディレクトリからの相対パス）を、1 回の呼び出しにつきパスごとに 1 回数える。`rg`・`grep`・`fd`・`find` から始まるシェルコマンドでは、出力から特定できる絶対パスも拾う。シェルの構文や展開は解釈しない。リダイレクトによる書き込みなども数えうるため、日中に触れられた目安であり、厳密な読み取り回数ではない。振り返りや夜の係の参照は含めない。
- 新しいセッションへの切り替え時に、セッション置き場の `current.json` に次のセッション・夜の `seq`・差分の基準とともに、参照された相対パスと配置の時間帯での参照日を保存する。配置の当日を含む直近 30 日分の参照日を残し、期間内に参照が無ければ最後の日だけを残す。保存済みの UTC の日付は変換せずに使うため、境目で 30 日の集計が 1 日ずれることがある。検索語・コマンド・本文は集計には保存しない。整理係の見取り図には最終参照日と直近 30 日の参照回数を添える。
- 照合係・整理係は Pi の標準ツール一式や拡張、MCP、skill を読み込まず、専用のファイル操作だけを使う。記憶の読み書き（`.git` は対象外、`extensions/` は読み取りのみ）ができ、整理係はファイルの移動・削除もできる。日中のセッションとサブエージェントの記録、`/sources` は照合係だけが読み取る。ファイル名の `find`、文字列の `grep` も同じ範囲を検索し、セッションの置き場では渡された記録だけを対象にする。`read` は行と列で続きが読めるため、長い JSONL の行も末尾まで読める。JSONL に埋め込まれた画像データは `read` と `grep` の表示から省くが、画像と同じ行にあるテキストは保持する。この制限はツールの境界であり、同じ UID の別プロセスからの並行変更や、後から記憶を読む日中のセッションの動作までは隔離しない。

### 記憶の参照のスナップショット

- 日中の本体セッションから収集した `memoryReads` を、手順を実行した夜の `POST /v1/sessions/rotated` にオプションの `memory_reads` として付ける（型は `MemoryReadsSnapshot`）。新しいセッションが開けなかった夜でも、収集できたなら段の報告と一緒に送ってよい。段を回さずに `{agent, seq}` だけ再送するときと、収集できなかったときは省く。
- 形は `{day: "2026-11-23", files: [{path: "guide.md", dates: ["2026-11-22", "2026-11-22"]}]}`。 `day` は収集時の配置の時間帯の日付、 `files` はスナップショット全体で、参照がなければ空配列。 `path` は記憶からの相対パス（参照の修正をコミットする口と同じパスの決まり）で重複させない。 `dates` は参照 1 回につき配置の時間帯の日付を 1 つとし、同じ日の繰り返しを残す。当日を含む 30 日分を残し、その期間に参照がないパスは最後の日だけを残す。本文・検索語・コマンド・ツール出力は送らない。
- backend は `seq` と `stages` がある場合だけ受け付ける。 `day` と `dates` は実在する日付の `YYYY-MM-DD`、 `dates` は空でなく `day` より後の値を含めない。形が違えば `400` で報告全体を受け取らない。通常の sandbox API の body 上限に従う。
- 正しい報告は従来どおり `204`。backend が保持するのは最大の `seq` のスナップショット 1 組だけ。同じ `seq` の再送も加算せず置き換える。 `memory_reads` を省いた報告や後から届いた古い `seq` の報告は既存のスナップショットを消さない。未送信の配置は UI では件数不明になる。記録の保存に失敗しても夜の切り替えは断らない。

## 本体の状態

`GET /v1/status?agent=main` は、現在の状態を `200` と `AgentStatus` で返す。sandbox の通常の認証が必要である。本体の通常のターンの開始時に読み、読めない場合は状態を添えずターンを続ける。

| 欄 | 中身 |
| --- | --- |
| `sleep` | 起きていれば `{state: "awake"}`。寝つく間は `{state: "falling_asleep", wake_at}`、寝ていれば `{state: "asleep", wake_at}`。 `wake_at` は配置の時間帯での RFC 3339 の予定時刻 |
| `sleepiness` | backend が計算した眠気。0〜100 の整数 |
| `mood` | 本体が決めた現在の気分。初回の設定前は `null` |
| `mood_face` | 気分の顔。表情の 9 種の 1 つ。保存済みの気分に顔が無ければ `null` |
| `outfit` | いまの服の `{id, name}`。たんすが無いか、着ている服が無ければ `null`（[backend.md の「いまの服」](backend.md#いまの服)） |
| `avatar_revision` | `outfit` と同じ読み取りの描画の版（[backend.md の「いまの服」](backend.md#いまの服)）。確定済みの記憶に `avatar/appearance.yaml` が無いか、たんすをまだ取り込んでいなければ `null` |
| `awake_seconds` | 実際に起きた時刻からの秒数。眠りの間は増えない |
| `context` | 直近の本体の通常のターンのコンテキストを表す `{tokens, context_window}`。報告がなければ欄ごと省く |
| `paused` | オーナーが[止めている](backend.md#停止)なら `true`、そうでなければ `false` |
| `paused_at` | 止めた時刻（RFC 3339）。止まっていなければ省く |

計算と起点の決め方は [backend.md の「眠気」](backend.md#眠気)。オーナーは個人ページの [「今の様子」](ui-api.md#今の様子) でも同じ状態を読める。

## モデルの設定

- `GET /v1/model-settings?agent=main` は保存設定だけを `200` と `{selection, night_selection, sub_agent_selection}`（`ModelSelectionResponse`）で返す。`night_selection` は夜の照合係と整理係の組、`sub_agent_selection` はサブエージェント用の組。保存設定がなければそれぞれ `null`。sandbox の通常の認証が必要で、候補一覧・既定値・報告の期限・保存設定は変更しない。[記憶評価 CLI](memory-eval.md) はこの口で日中のモデル設定を読む。評価の問いや結果はこの API を通らない。
- `PUT /v1/model-settings` は `{agent: "main", models, default, night_default}`（候補と既定の型は [UI 向けの API の仕様](ui-api.md) の「設定」）。夜の既定がなければ `night_default` に `null` を送る。名前・ID・コンテキスト・思考の深さだけを送る。鍵や接続先は送らない。Pi の `ModelRuntime.getAvailable` が認証を確認した一覧を使う。
- backend は一覧をメモリに置き、最後の報告から 2 分で期限切れにする。`200` で `GET` と同じ `ModelSelectionResponse` を返す。sandbox からの要求はオーナーの設定を書き換えない。
- runner は起動後の poll と各ターンの前に報告し、各ターンの開始時点の設定をセッションに適用する。本体と夜の振り返りには日中の組を、サブエージェントには[本体の指定と既定から決めた組](#サブエージェントのモデルの決め方)を使う。夜の照合係と整理係には夜の組を使い、決め方は [Kubernetes 配置の手引き「モデルの設定」](../deploy/kubernetes/README.md#モデルの設定) のとおり。通信に失敗したらログに残し、最後に読めた設定を使う。まだ読めていなければ既定のままにする。
- [Claude bridge](../deploy/kubernetes/README.md#claude-bridge任意) が使える配置では、拡張が登録した利用可能なモデルのうち、ID 全体が `claude-opus-<major>-<minor>` か `claude-sonnet-<major>-<minor>` のものだけを比べる。系列ごとに `major`、次に `minor` を十進整数として比べ、新しい 2 版までを報告する（[ADR-0152](adr/0152-offer-the-two-newest-opus-and-sonnet-versions-and-keep-selections.md)）。
- 比べた版のうち、オーナーが保存した 3 組と、閉じていないサブエージェントの仕事ごとの指定にある版も報告する。runner は仕事を復元し、報告前に `GET /v1/model-settings` で保存設定を読む。再起動直後の最初の報告にも選択中の版が入る。
- 拡張が登録しなくなった版は候補から外すが、設定や指定は消さない。選択済みの bridge モデルが使えないときは、別のモデルで代用せず、該当のターンや夜の段を失敗として報告する。API の形は他のモデルと同じである。
  選択済みの bridge が使えずモデル要求に進めなかったターンでは、同じ出来事で失敗を繰り返さないよう、出来事をセッションに入れず、失敗を報告してから ack する。
- モデルを替えるとき、新しいコンテキストから最大出力分を引いた大きさを既存の履歴の見積もりが超えるなら、切り替え前に Pi で compaction を試みる。失敗をログに残し、切り替えそのものは止めない。通常の自動 compaction は Pi に任せる。

### 日中のシステムプロンプトの補強

- Pi の `models.json` の `providers.<provider>.models[].promptGuidance` に `true` を指定すると、該当モデルを使う日中の本体ターンに補強を加える。`false` または省略では共通ベースのみを使う。runner は起動時に印を読み、真偽値以外はエラーにする。
- Web UI でモデルを替えると、切り替え先を使う最初のターンから補強の有無が変わる。印はモデル選択には影響しない。同じモデルの日中ターンでは補強の内容は変わらない。
- サブエージェントや夜のターンには補強を加えない。本体セッションを使う夜の振り返りも対象外。
- [ツールの繰り返しの歯止め](#ツールの繰り返しでターンを終えるとき)には、日中の本体だけでなく、夜の各ターンとサブエージェントにも同じ印を使う。最初の要求先の provider とモデル ID で判定し、仮想モデルなら最初の振り分け先を見る。判定はターンの途中で変えない。印がない場合と Claude bridge は対象外。

### 終わったターンの畳み込み

- 畳み込みが有効な本体セッションでは、モデルに要求を送る直前に終わったターンの履歴を短くする。出来事と地の文は残し、思考は省く。セッションの記録と活動の記録は変えない。
- [ADR-0077](adr/0077-keep-folded-tool-calls-as-tool-messages.md) に従い、assistant メッセージの直後に、各呼び出しと同じ ID を持つツール結果を一つずつ続ける。結果がない呼び出しにはエラー扱いの定型結果を付ける。Pi が再送しない、エラーまたは中断で終わった assistant メッセージからは呼び出しも結果も送らない。
- 以下の例外を除き、`JSON.stringify` した引数が Unicode コードポイントで 200 文字以下なら、名前と引数は変更せず、結果を `(output folded)` に置き換える。200 文字を超えたら、元のツール名を示す履歴用の印に置き換える。この印は同じ呼び出し ID の `folded` で、引数は `{"tool":"<元のツール名>"}`、結果は `(call and output folded)` とする。引数を途中で切り詰めない。`folded` は履歴専用で、ツールの定義には加えない。
- `reply`・`dm`・`reply_to_agent` は、元の結果がある場合は引数を切らず、短くした結果を残す。
- [ADR-0135](adr/0135-keep-skill-and-memory-reads-in-folded-turns.md) に従い、オーナー・記憶・image の skill の置き場か `/memory` の下で成功した Pi 本体の `read` は、結果に画像がなければ引数と本文を残す。パスは引数の綴りで判定する。先頭の `@` や Unicode の空白もそのまま使う。`~`、`~/` と相対パスは HOME を基準に解決し、`file://` はファイルパスに変換して判定する。
  - 本文は 1 回につき先頭から Unicode コードポイントで 24,000 字まで。Pi が末尾に付ける続きの案内は字数に含めず、本文が収まれば案内ごと残す。超えたら本文を切り、元の案内に代えて `[Use offset=<行番号> to continue.]` を添える。行番号は 1 始まりで、行の途中で切れたときはその行を指す。
  - 同じパス・`offset`・`limit` で最後に残した結果と、切る前の全文が同じなら、同じターン内でも結果を `(already read above, unchanged: <path>)` に置き換える。変わっていれば前の版を残したまま、新しい版も上限まで残す。

### モデル要求の画像の上限

- 接続先が 1 回の要求で受け取る画像の上限は、Pi の `models.json` の `providers.<provider>.maxImagesPerRequest` に 0 以上の整数で書く。runner は起動時に読む。0 は画像を送らない、未指定は制限なし。不正な値は起動時にエラーになる。
- 各モデル要求の直前に、畳み込み後の文脈に載るユーザー発言・ツール結果などの画像を数える。上限を超えたら新しい画像を優先し、古い画像から `Image omitted from the model request.` で始まる文に置き換える。対応する添付や `read` のパスが分かる場合は添える。セッションの記録は書き換えない。
- 本体・サブエージェント・夜のターンで共通。接続先のエラーを受けて上限を変更したり、画像を減らしてその場で再試行したりはしない。

### 直前のモデル要求が失敗したとき

本体のセッションの最後のモデル応答がエラーなら、runner は同じセッションの次のターンの入力に `<runner_notes>` の JSON として `model_error` を添える。文は `The previous model request failed:` に続けてエラーの内容（最大 1,000 UTF-16 コード単位、省略の印を含む）を載せる。再起動後に同じ出来事が届き直した場合も、セッションの記録から付ける。配送と ack の扱いは変えない。

日中のセッションを使う夜の振り返りも同じ扱い。照合係・整理係・翌日のセッションは別々に開くので、前の段のエラーは引き継がず、段の失敗は従来どおり活動の記録に残す。

## 状態コード

成功で body の無いもの（ack・途中経過・書きかけ・ターンの終わり・使用量・記憶の参照の修正コミット・サブエージェントの状態・切り替えの知らせ）は `204`、形が違えば `400`、認証が通らなければ `401`、口の無い道は `404`、道はあるが method が違えば `405`、body が上限（16 MiB。A2A の返事は 32 MiB、試し描きの報告は 34 MiB）より大きければ `413`。backend が本物の token を設定されていなければ、すべての要求を `401` で断る。
