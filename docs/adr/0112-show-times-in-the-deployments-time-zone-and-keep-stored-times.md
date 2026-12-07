# 0112. 人とエージェントに見せる時刻は配置の時間帯で描き、保存と部品の間の時刻は変えない

- Date: 2026-12-07
- Status: Accepted

## Context

エージェントが読むターンの入力では、1 つの行の中に、配置の時間帯の時刻と UTC の時刻が混ざっている。`Asia/Tokyo` の配置で、家から人の眠りの変化が届いた行は次のとおりである。

- `occurred_at` は `2026-12-05T14:00:00.000+09:00` である。
- `summary` は `Lee is asleep since 2026-12-05T00:40:00.000Z (wake planned at 2026-12-05T08:00:00.000Z)` である。
- `text` に入る payload の JSON では、`occurred_at` が `2026-12-05T05:00:00.000Z` である。同じ瞬間が、同じ行に 2 つの形で並ぶ。

オーナーは、人とエージェントに見せる時刻をローカル時刻にそろえるよう求めた。どの時間帯を使うかと、保存と通信の時刻まで変えるかは、既存の契約から切り分けることにした。

いま配置の時間帯で見せている時刻は 3 つだけである。どれも backend が、sandbox 向けの口で渡すときに直している。

- 渡す出来事の `occurred_at`。保存した値は変えず、渡すときだけ同じ瞬間を配置の時間帯で書く。この変更は ADR を書かずに入った。
- status の眠りの `wake_at`。
- `sleep` の答えの `wake_at`。

ほかの時刻は、作った部品の表記のまま見えている。

- エージェントには、次の時刻が UTC の `Z` で見える。家のプラグインが `summary` に埋める時刻、inline の出来事の payload を JSON にした `text`、heartbeat と起きたときの `pending` と `plugin_notes`、裏の仕事の終わり、CLI `house` の出力、裏の仕事の道具の答え、夜の照合係の入力である。
- `plugin_notes` と CLI `house` に出るほかのエージェントの起きる時刻は、そのエージェントの配置の時間帯で見える。
- 整理係の見取り図の日付は UTC の日付である。
- 人には、個人のページの活動の記録のきっかけとして、家のプラグインの `summary` がそのまま見える。記憶の画面の「最後に読まれた日」は UTC の日付で、画面はそれをブラウザの日付と比べて「今日」「昨日」を付ける。
- Slack の出来事の描いた文は、runner の時間帯で描いている（[ADR-0029](0029-slack-events-inline-drawn-as-channels-and-threads.md)）。

一方で、UTC で持つことに意味のある所がある。

- backend は SQLite の時刻の列を、文字列のまま比べて並べている。heartbeat に載せる失敗の一覧は、時刻の文字列の大小で絞り、その順に並べる。形が混ざると順番が壊れる。
- `/sources` の行と SQLite の `occurred_at` は、受けた表記のまま残すと決めている。
- 家は、時間帯の違いうる複数の配置をつなぐ。家は時間帯の設定を持たない。家の API の時刻は UTC で、家のプラグインは UTC であることを確かめてから受ける。

配置の時間帯は、いま 2 か所に書かせている。

- backend の `PENELOPE_TIME_ZONE` である。無ければ `TZ` を、それも無ければ UTC を使う。渡す出来事の `occurred_at`、`/sources` のファイルの日付、cron の式、棚卸しの日付に使う。
- sandbox の `TZ` である。Slack の描いた文、`slackctl` の時刻、エージェントが `date` で見る時刻に使う。
- receivers のコンテナには、時間帯の設定が無い。

2 つが食い違う配置では、1 つのターンの入力の中で、`occurred_at` と Slack の描いた文の時間帯が違ってしまう。描いた文はオフセットを書かないので、エージェントには区別がつかない。cron の式も、エージェントが `date` で見た時間帯とは別の時間帯で読まれる。natsumi からの移行の手引きは、2 つを同じ時間帯にしておくよう書いているだけである。

backend は payload の形を知らない（[ADR-0002](0002-one-intake-and-a-runner-that-pulls-events.md)、[ADR-0013](0013-event-contents-in-sources-and-summaries-in-turns.md)）。ターンの入力の行は runner が組む（[ADR-0017](0017-turn-input-as-json-lines-in-events.md)）。heartbeat の `plugin_notes` には、受信元が預けた JSON を載せる（[ADR-0073](0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md)）。

ここで使う言葉は次のとおりである。

- **配置の時間帯**: 1 つの配置が、人とエージェントに時刻を見せるときの時間帯。`Asia/Tokyo` のような名前で書く。
- **見せる時刻**: 人かエージェントが読む文字列に入る時刻。ターンの入力、道具の答え、CLI の出力、夜の係の入力、人の画面がそのまま見せる文字列である。
- **保存する時刻**: backend と家の SQLite、`/sources`、セッション置き場の `current.json` に書く時刻。
- **部品の間を流れる時刻**: 部品どうしの口と、外とのプロトコルで受け渡す時刻。sandbox 向けの口、取り込み口の封筒、家の API、A2A、活動の記録である。
- **構造を持つ時刻**: JSON の値で、文字列の全体が RFC 3339 の瞬間であるもの。
- **自由文に埋め込む時刻**: 要約や答えの文の中に書く時刻。

## Decision

適用範囲は、penelope の部品が人とエージェントに見せる時刻と日付である。外のサービスや人が本文に書いた時刻（Slack の発言の中の時刻など）は対象外とする。

### 1. 見せる時刻は、配置の時間帯で描く

- 人とエージェントに見せる時刻は、配置の時間帯のオフセット付きの RFC 3339 で描く。たとえば `2026-12-05T14:00:00.000+09:00` である。
- 描き直しは瞬間を変えない。同じ瞬間を、配置の時間帯の表記にするだけである。
- 人の画面（個人のページ、家の画面、iPhone アプリ）が時刻の値から描く時刻は、これまでどおり端末の時間帯で描く。本項が変えるのは、画面がそのまま見せる文字列（活動の記録のきっかけの要約、道具の結果）である。
- 日付だけの値は項 5 で決める。

### 2. 保存する時刻と、部品の間を流れる時刻は変えない

- 保存する時刻と部品の間を流れる時刻は、いまの形のままとする。UTC の `Z` か、送り手の表記である。
- sandbox 向けの口のうち、すでに配置の時間帯と決まっている 3 つ（渡す出来事の `occurred_at`、status の眠りの `wake_at`、`sleep` の答えの `wake_at`）は、その契約のまま残す。渡す出来事の `occurred_at` を配置の時間帯で渡すことは、本 ADR が記録する。
- 家は時間帯を持たない。家の API は UTC の時刻を返し続ける。

### 3. 配置の時間帯の値は 1 つにする

- 配置の時間帯の正は、sandbox の時間帯の設定とする。エージェントが `date` で見る時間帯であり、runner と sandbox の CLI が描く時間帯である。
- backend と receivers は、配置から同じ値を受け取る。backend の時間帯の設定は、上書きとして残す。
- 時間帯の設定が無い配置は、UTC で描く。

### 4. 構造を持つ時刻は runner が 1 か所で描き直し、自由文に埋め込む時刻は文を作る部品が描く

- 構造を持つ時刻は、runner がターンの入力の行を作るときに、1 か所で描き直す。対象は行の `occurred_at`、payload を JSON にして載せる `text`、`pending`、`status`、`plugin_notes` である。
- runner は中身の形を知らずに描き直す。文字列の全体が RFC 3339 の瞬間である値だけを置き換える。受信元の名前では分けない（[ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 4（待ち行列とターンの処理は、受信元の名前を知らない））。
- 自由文は書き換えない。発言の本文（payload の `text`）、`summary`、Slack の描いた文がこれに当たる。
- backend は payload に触れない（ADR-0002 の Decision 項 1（取り込み口は 1 つ、契約も 1 つ）、ADR-0013 の Decision 項 1（中身は backend が `/sources` に追記する））。
- 自由文に埋め込む時刻は、その文を作る部品が配置の時間帯で描く。家のプラグインの `summary`、CLI `house`、道具の答え、夜の照合係の入力がこれに当たる。

### 5. 見せる日付は、配置の時間帯の日付にする

- `/sources` のファイルの日付と棚卸しの日付は、すでに配置の時間帯の日付である。変えない。
- エージェントと人に見せる日付のうち、いま UTC の日付であるもの（整理係の見取り図の日付、記憶が最後に読まれた日）は、配置の時間帯の日付にする。
- 瞬間から数える長さ（夜の照合を持ち越す日数など）は、UTC のまま数える。
- すでに保存した UTC の日付は書き換えない。

### 6. エージェントが道具に渡す時刻は変えない

- `sleep` の起きる時刻と予約の時刻は、いまもオフセット付きの RFC 3339 を受ける。このまま受ける。
- cron の式は、これまでどおり配置の時間帯で読む。

### 版が混ざる間に守ること

- 1 つの配置の runner・receivers・backend は、同じ Pod の中にあり、同じ版で入れ替わる。
- 家の API は変えないので、家と配置の版が混ざっても互いに読める。
- 待ち行列に残っている古い出来事も、描き直しは値の形だけで決まる。新しい runner は古い出来事の時刻も同じように描く。古い `summary` に埋め込まれた UTC の時刻は、そのまま見える。
- 古い形を読み分ける分岐は生まれない。[ADR-0109](0109-mark-compat-branches-with-the-version-to-remove-them.md) の互換の印は要らない。

### 守る対象と、失敗したときの倒し方

- 守る対象は、時刻が指す瞬間と、記録の順番である。見せる形を変えても、瞬間と保存した値は変えない。
- RFC 3339 の瞬間として読めない値と、配置の時間帯で RFC 3339 に書けない値は、描き直さずにそのまま載せる。描けないことで出来事を落とさない。

### 本 ADR で決定しないこと

- 表記の細部（秒の端数の扱い、UTC のときの書き方）と、描き直す欄の一覧（委譲先: [出来事の仕様書](../events.md) の「ターンに入る形」、[sandbox 向けの口の仕様書](../sandbox-api.md) の「出来事を取る」、[家の仕様書](../house.md) の「CLI」、[receivers の仕様書](../receivers.md) の「家のプラグイン」）
- 配置の時間帯の値を backend と receivers に配る仕組み（委譲先: [配置の手引き](../../deploy/kubernetes/README.md) と [backend の仕様書](../backend.md) の「設定」）
- エージェントが名付けるファイルの日付（日記など）を、どの時間帯で決めるか（委譲先: エージェント自身と image の skill。[ADR-0008](0008-prompts-state-facts-and-leave-the-how.md) の方針に従う）

## Consequences

- 1 つのターンの入力の中で、時刻が 1 つの時間帯にそろう。同じ瞬間が 2 つの形で並ばない。
- backend の時間帯を上書きした配置でも、ターンの入力・道具の答え・CLI・Slack の描いた文は、runner の時間帯にそろう。
- 受信元を足しても、payload の構造を持つ時刻は runner が描く。プラグインごとに直さなくて済む。
- 保存と通信は変わらないので、並べ替え、重複の除去、家と配置の間の契約は壊れない。
- 一方で、ターンの入力の `text` は payload の JSON そのままではなくなる。同じ時刻が、`/sources` の行では UTC、`text` では配置の時間帯で見える。
- 利用者が書いた値でも、文字列の全体が時刻だけなら描き直される。瞬間は変わらない。payload の `text` を持つ出来事の本文は対象外である。
- 自由文に時刻を埋める部品は、配置の時間帯を知る必要がある。receivers にも時間帯を配ることになる。
- オーナーが旅先で端末の時間帯を変えると、エージェントが見る時刻と人の画面の時刻の時間帯が食い違う。これは受け入れる。
- backend の時間帯を sandbox と違う値で上書きすると、cron の式と `/sources` のファイルの日付は backend の時間帯のままになる。上書きは残すが、使う理由は少ない。
- 見せる日付を配置の時間帯にした後しばらくは、保存済みの UTC の日付と混ざる。記憶の参照の 30 日の数えが、境目で 1 日ずれることがある。

いまのコードとの差は次のとおりである。どれも本 ADR より前に入った。

- runner: `packages/runner/src/turn-input.ts` の `single` は、`occurred_at`・`text`・`pending`・`status`・`plugin_notes` を受けた値のまま載せる。`text` は、payload に文字列の `text` が無ければ payload を JSON にしたものである。
- backend が採る `pending`: `packages/backend/src/a2a/inbox.ts` の `a2a_tasks` の `since` と、`packages/backend/src/record.ts` の `heartbeatFailures` の `at` は UTC である。
- runner が採る `pending` と裏の仕事の終わり: `packages/runner/src/jobs.ts` の `started_at`・`ended_at` と、`packages/runner/src/subagents.ts` の `since` は UTC である。
- receivers: 家のプラグイン（`packages/receivers/src/plugins/house.ts` の `envelope` と `describePersonStatus`）は、`summary` に家の UTC の時刻を埋める。payload と `heartbeatView` が作る `plugin_notes` は、家の UTC の時刻と、ほかの配置の時間帯の `wake_at` を持つ。
- CLI `house`: `packages/runner/src/house.ts` の `residentLine`・`personStatusLines`・`describe` と `locate` の出力は、家が返した時刻をそのまま出す。家の仕様書は、CLI が UTC のまま出すと決めている。
- 道具の答え: `packages/runner/src/tools.ts` の `job_start`・`job_list` の `started_at` は UTC である。`sleep` の答えの `wake_at` は backend の時間帯で描かれ、runner の時間帯ではない。
- 夜: `packages/runner/src/prompts.ts` の照合係の入力は、セッションの始まりと夜の切り替えの始まりを UTC で書く。`packages/runner/src/memory-map.ts` の見取り図は UTC の日付を載せ、表の説明に「Dates are UTC」と書く。
- 記憶の参照日: `packages/runner/src/night.ts`・`packages/runner/src/memory-reads.ts` と `packages/backend/src/memory-view.ts` は UTC の日付を使う。sandbox 向けの口の仕様書も UTC と書く。
- 配置: `deploy/kubernetes/base/statefulset.yaml` は、sandbox の時間帯を backend と receivers に配らない。receivers のコンテナに時間帯の設定は無い。

## Alternatives Considered

- **保存と通信の時刻も配置の時間帯にする**: SQLite の文字列の比較と並べ替えが、形の混ざった行で壊れる。家は時間帯の違いうる配置をつなぐので、家の API に 1 つの時間帯を選べない。`/sources` は受けた表記のまま残すという決まりにも反する。
- **backend が渡すときに直す**: `pending` は backend の形なので直せる。しかし payload と `plugin_notes` は、backend が形を知らない中身である。runner が足す `pending`（裏の仕事、サブエージェント）も直せない。2 か所の設定の食い違いも解けない。
- **受信プラグインが payload の時刻を書き換えて送る**: `/sources` に残る payload の形が、版の途中から変わり、記録が混ざる。直るのは家だけで、裏の仕事や Alertmanager の時刻は残る。
- **家が現地の時刻を返す**: 家は、どの配置の時間帯を使うかを決められない。家の API の UTC の契約も破る。
- **時刻を作る部品ごとに直す**: 直す場所が backend・runner・プラグインに散る。受信元を足すたびに同じ直しが要る。
- **家の `summary` から時刻を消し、payload の時刻に任せる**: receivers に時間帯が要らなくなる。しかし `summary` しか見ない所（活動の記録のきっかけ、家を inline にしていない配置のターン）で、情報が減る。

## Related ADRs

- Related: [ADR-0002 出来事は取り込み口 1 つの待ち行列に入れ、sandbox の runner が取りにいく](0002-one-intake-and-a-runner-that-pulls-events.md)（Decision 項 1（取り込み口は 1 つ、契約も 1 つ）の、backend は中身の形を知らない点を保つ）
- Related: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md)（`/sources` の中身は変えない。Decision 項 2（ターンには要約と場所だけを渡す）の inline の中身は、時刻の表記だけを描き直して載せる）
- Related: [ADR-0017 ターンの入力は 1 行 1 件の JSON を `<events>` で囲み、1 件の型を契約にする](0017-turn-input-as-json-lines-in-events.md)（行の形と型は変えない。欄の値の時刻の表記を決める）
- Related: [ADR-0029 Slack の出来事はターンに inline で載せ、前のターンからの変化をチャンネルとスレッドの形で描く](0029-slack-events-inline-drawn-as-channels-and-threads.md)（描いた文は自由文として書き換えない。描いた文の時刻は、配置の時間帯の正である sandbox の時間帯で描かれる）
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)（`sleep` の起きる時刻と、Decision 項 6（週の棚卸しは、前に成功した棚卸しの日付から 7 日以上後の最初の眠りで行う）の配置の時間帯の日付）
- Related: [ADR-0073 receivers のプラグインは本体の status を読み、heartbeat に載せる様子を預けられる](0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md)（Decision 項 2（プラグインは、heartbeat に載せる様子を預けられる）の様子は、時刻の表記だけを描き直して行に載せる）
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（Decision 項 4（待ち行列とターンの処理は、受信元の名前を知らない））
- Related: [ADR-0109 互換の分岐には消す版を書き、その版を出したら CI で落とす](0109-mark-compat-branches-with-the-version-to-remove-them.md)（本 ADR の変更は互換の分岐を生まない）
- Related: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md)（エージェントが名付けるファイルの日付）

## References

- penelope の commit「Deliver event times in the configured time zone」（`f1857c8`、2026-11-19。2026-12-07 確認）: 渡す出来事の `occurred_at` を配置の時間帯で渡し、SQLite と `/sources` の値は変えない変更。ADR は無い
- [sandbox 向けの口の仕様書](../sandbox-api.md) の「出来事を取る」「眠りを求める」「本体の状態」「セッションの切り替えの知らせ」（2026-12-07 確認）: 配置の時間帯で渡す 3 つの時刻と、記憶の参照日を UTC とする記述
- [出来事の仕様書](../events.md) の「`/sources`」と「ターンに入る形」（2026-12-07 確認）: `occurred_at` を受けた表記のまま保存すること、ファイルの日付の時間帯、`text` と `plugin_notes` の載せ方、Slack の描いた文の時間帯
- [backend の仕様書](../backend.md) の「設定」の `PENELOPE_TIME_ZONE` と、`packages/backend/src/config.ts` の `loadConfig`（2026-12-07 確認）: backend の時間帯は `PENELOPE_TIME_ZONE`、無ければ `TZ`、それも無ければ UTC
- [家の仕様書](../house.md) の「CLI」（2026-12-07 確認）: `house status` と `house locate` は家の UTC の時刻をそのまま出す
- `deploy/kubernetes/base/statefulset.yaml`、`deploy/kubernetes/example/backend.env`、`deploy/kubernetes/example/sandbox/env`、[natsumi からの移行の手引き](../migrate-from-natsumi.md)（2026-12-07 確認）: 時間帯を 2 か所に書かせていること、receivers に時間帯の設定が無いこと
- `packages/backend/src/record.ts` の `heartbeatFailures`（2026-12-07 確認）: 時刻の列を文字列のまま比べて並べる
- `packages/backend/src/time.ts` の `deliveryTimeIn`（2026-12-07 確認）: 瞬間を変えずに配置の時間帯の表記にし、変換できない値はそのまま返す。`0001-01-01T00:00:00Z` のように RFC 3339 のオフセットで書けない時刻は元の値を返す
- 時刻の棚卸しの記録（非公開、2026-12-07 確認）: 見える時刻の一覧と、ターンの入力の行を実際に組んで混在を確かめた結果
- オーナーの依頼（非公開、2026-12-07 確認）: 人とエージェントに見せる時刻をローカル時刻にそろえる
