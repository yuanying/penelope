# 0137. オーナーは backend のコンテナのコンソールから本体のセッションに直接話しかけ、ターンを書きかけから見る

- Date: 2026-12-23
- Status: Accepted（未実装）

## Context

オーナーがエージェントと話す道は、家の DM と部屋である（[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)）。エージェントは `reply` と `dm` で家に話し、ターンの地の文は返事としては届かない。本体のシステムプロンプトもそう伝えている（[ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md) の Decision 項 1（本体の共通ベースをターンの流れに沿って組み直す））。オーナーがターンの中身を見る道は、個人のページの活動の記録である。思考、地の文、ツールの呼び出しと結果は、runner がブロックを閉じるごとに backend へ送り、backend が記録してから個人のページに流す（[ADR-0083](0083-stream-turn-activity-on-the-personal-page.md)）。

オーナーは 2026-12-22 に、端末から住人の本体に直接つなぎたいと求めた。そこでは Pi の画面のような端末の画面が開き、本体の思考と地の文を見ながら話しかけられる。住人が `reply` や `dm` をすれば、ふだんどおり家に届く。サブエージェントにも画面を切り替えたい。最初に使うのは、元のクラスタの外の機械にいる住人である（[ADR-0136](0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md)）。

いまの仕組みで、この求めに関わる事実は次のとおりである。

- runner は Pi の `message_update` を購読しているが、送るのはブロックが閉じたとき（`thinking_end`・`text_end`・`toolcall_end`）だけである。Pi は書きかけの差分（`text_delta`・`thinking_delta`）も出している。
- 1 つの Pod の 4 つのコンテナは、網の名前空間を共有する。Pod の中で TCP で待ち受けた口には、sandbox からも loopback で届く。そのため、Pod の中のコンテナどうしの口は Unix socket だけで待ち受け、その socket は使うコンテナだけが mount する（[ADR-0014](0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)）。
- backend のコンテナは Node の image で、読み取り専用のルートのファイルシステムで動く。backend の SQLite、sandbox 向けの口の本物の token、ログインの鍵は、backend のコンテナに mount してある。
- Kubernetes では、コンテナの中でコマンドを動かす `kubectl exec` は RBAC の `pods/exec` で許す。許せる Pod は名前で絞れる。
- Pi の端末の画面の部品は、Pi と同じ版の `@earendil-works/pi-tui` として公開されている。Pi 本体（`@earendil-works/pi-coding-agent`）も、同じ版のこの部品に依存する。

ここで使う言葉は次のとおりである。

- **コンソール**: オーナーが backend のコンテナの中で動かす端末の画面（`penelope-console`）。本体とサブエージェントのターンを見て、本体に話しかける。
- **地の文**: [ADR-0015](0015-fold-ended-turns-before-they-are-sent.md) と同じく、ターンの中で書いた文のうち、ツールの呼び出しでも思考でもないもの。
- **書きかけ**: 思考と地の文のブロックのうち、まだ閉じていない部分。Pi の差分から作る。
- **つないでいる**: オーナーのコンソールが backend の socket につながっていること。

## Decision

適用範囲は、コンソールを有効にした配置での、オーナーと本体のセッションの間の直接の入出力である。家の会話、`reply` と `dm` の届け先、DM の記録の正が家にあること、家と配置の 3 つの継ぎ目（[ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 2（配置の側が家に触れるのは 3 つの継ぎ目だけ））は変えない。サブエージェントの決まり（[ADR-0022](0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md)）も変えない。

### 1. コンソールは本体のセッションへの入り口で、家の会話の場ではない

- コンソールは、本体のセッションに直接話しかけ、ターンの中身を見る道具である。オーナーとエージェントの会話の場ではない。
- コンソールを `reply` と `dm` の届け先にしない。会話の出口の抽象も足さない（ADR-0108 の Decision 項 1（家は会話の正であり、`reply` でオーナーと話す配置の前提である））。ADR-0108 の「本 ADR で決定しないこと」にある 2 つ目の会話の場には当たらない。
- コンソールのやりとりは、家の DM の記録に残さない。記録は本体のセッションと活動の記録である。夜の振り返りは、ほかのターンと同じくセッションから読む。
- コンソールは家を通らない。家の画面にもコンソールの入口を置かない。

### 2. 打った言葉は、backend の中の受信元 `console` の出来事にする

- オーナーがコンソールで打った言葉は、backend が中で作る出来事にして、本体の待ち行列に入れる。受信元は `console` である。オーナーの発言を backend の中の受信元にした最初の形（[ADR-0002](0002-one-intake-and-a-runner-that-pulls-events.md) の Decision「基本の受信元は backend の中、それ以外は receivers」）と同じである。
- runner に別の入力の口は作らない。眠り、停止、夜の切り替え、活動の記録、steer の扱いを、いまの待ち行列のまま当てるためである。
- `console` の出来事は、いつもすぐ渡し（`now`）、中身をそのままターンに載せる（inline）。ターンの途中に届いたら、ほかの `now` の出来事と同じく steer でそのターンに入る。待ち行列とターンの処理に `console` の名前の分岐は足さない。inline の受信元の集合に入れるのは設定の段で行う（ADR-0108 の Decision 項 4（待ち行列とターンの処理は、受信元の名前を知らない））。
- `console` の出来事には答える口（`answer_via`）を付けない。答えは地の文なので、道具の名前もコマンドも無い。`console` の出来事は、送信の念押し（[ADR-0060](0060-answer-through-the-event-source.md) の Decision 項 3（どの口も試みていなければ、同じターンで一度だけ念を押す））の対象にならない。
- 同じターンに `answer_via` のあるほかの出来事（家の DM など）が入り、その口を試みずに終わったときは、念押しはこれまでどおり働く。念押しの文は、列挙した出来事の答える口で何も送られていないことだけを伝え、ターンの地の文が誰にも届かなかったとは言わない。コンソールへの答えを家にも送り直すよう促さないためである。この文はどのターンでも同じにし、受信元の名前で分けない（ADR-0060 の Decision 項 3 の、知らせが伝える中身のうち「ターンの文は返事として届いていないこと」を置き換える）。
- 取り込み口は `console` の名前の出来事を断る。receivers のプラグインがオーナーのコンソールを名乗れないようにするためである。
- 送れるのは文字だけである。画像の添付は持たない（「本 ADR で決定しないこと」）。

### 3. 住人はコンソールの出来事に地の文で答え、`reply` と `dm` は家の道具のまま

- 「地の文は返事として届かない」という前提（ADR-0060 の Decision 項 2（封筒からターンの行まで値を保つ）の返事の一般則と、ADR-0117 の Decision 項 1・2）を、`console` の出来事に限って変える。`console` の出来事への答えは、そのターンの地の文として、つないでいるオーナーに読まれる。
- コンソールを有効にした配置では、本体のシステムプロンプトが事実として次を書く。`console` の出来事は、オーナーがこのセッションに直接打った言葉であること。答えはターンの地の文としてオーナーに読まれること。`reply` と `dm` の届け先は変わらないこと。家の設定がある配置では、`dm` で送ると同じ答えが家の DM にも重なって届くことも書く。家の設定が無い配置では `dm` は届かないので（ADR-0108 の Decision 項 5（家を使わない配置を認める））、`dm` には触れない。
- 有効でない配置のシステムプロンプトには書かない。届かない出来事の説明を足さないためである。
- 住人には、オーナーがいまつないでいるかを知らせない。住人が知るのは、`console` の出来事が来たら地の文で答えることだけである。オーナーが見ているだけでは、住人の振る舞いを変えない。
- オーナーがコンソールを閉じた後に書かれた地の文は、誰にも読まれないことがある。活動の記録には残る。

### 4. コンソールは penelope の機能で、配置ごとに有効にする

- コンソールは penelope の機能として、すべての配置の image に入れる。使うかは配置ごとに決め、既定は無効である。
- 配置の指定は backend の設定 1 つである。設定が無ければ socket を作らず、`console` の出来事も作らない。
- runner は自分の設定を持たず、backend に尋ねてコンソールの有無を知る。backend と runner で有無が食い違う配置を作らないためである。runner は、答えを得るまで本体の日中のセッションを開かない。システムプロンプトの説明（項 3）と書きかけの送信（項 8）は、有効な配置でだけ行う。
- 有効でない配置でコンソールを起動したときは、有効でないことを示して終わる。

### 5. コンソールは backend のコンテナの中で動き、backend とは sandbox から届かない Unix socket でつなぐ

- コンソールは backend の image に入れる。オーナーは `kubectl exec -it <Pod> -c backend -- penelope-console` で動かす。新しいコンテナ、ポート、鍵は足さない。
- オーナーであることは、Kubernetes の RBAC で確かめる。backend のコンテナで `exec` できる者をオーナーとみなす。その者は、すでに backend のコンテナの SQLite、token、ログインの鍵を読める。コンソールは、その者にできることを広げない。
- コンソールと backend は、Unix socket でつなぐ。socket は backend のコンテナの中だけにあり、ほかのコンテナに mount しない（ADR-0014 の Decision「Pod の中の口は Unix socket だけで待ち受ける」）。
- コンソールの口は TCP では待ち受けない。localhost の口にすると、網の名前空間を共有する sandbox から届き、エージェントがオーナーのコンソールを名乗って自分のセッションに話しかけられるためである。
- ssh で入れる道は、後から ssh の `ForceCommand` で同じコマンドを被せれば作れる。本 ADR では決めない。
- 個人のページの GitHub OAuth（[ADR-0010](0010-github-oauth-for-people-tokenreview-for-a2a.md) の Decision「オーナーは GitHub OAuth」）は変えない。コンソールは網を通らないので、そのログインを使わない。
- コンソールの口は、オーナーのログインを持たずに活動の記録を読む。backend のコンテナで `exec` できることをオーナーの確かめとする、この口だけの例外である（ADR-0038 の Decision「守る対象と、失敗したときの倒し方」の、記録はオーナーのログインで読む UI の口からだけ読めるという点を、この口について置き換える）。sandbox からは、これまでどおり読めない。
- ADR-0083 の Decision 項 1（記録に残るブロックを、その配置のオーナーだけに届ける）の、有効なオーナーセッションが無ければ配信せず、失効したら配信を止めるという決まりは、個人のページの配信についてのものとして読む。個人のページの認証は変えない。
- backend のプロセスが終わると、backend のコンテナが再起動し、その中で動いていたコンソールも終わる。オーナーは `kubectl exec` をやり直す。backend が動いたまま接続だけが切れたときは、コンソールが自分でつなぎ直す。

### 6. コンソールは TypeScript と Pi の端末の部品で作る

- コンソールは TypeScript で書き、Pi と同じ端末の画面の部品（`@earendil-works/pi-tui`）を使う。部品の版は、runner の Pi にそろえる。
- コンソールと backend の間の型は `packages/contract` に置く。

### 7. コンソールは本体とサブエージェントを見せ、話しかけられるのは本体だけ

- コンソールは、本体と、閉じていないサブエージェントのターンを見せる。見せるものは、思考、地の文、ツールの呼び出しと結果である。活動の記録と同じものである。
- サブエージェントは、画面を切り替えて見るだけである。話しかけられるのは本体だけである。サブエージェントは本体とだけ話し、オーナーから見た相手は本体 1 人である（ADR-0022 の Decision「サブエージェントは本体とだけ話す」と「Web UI は見るだけ」のまま）。
- つないだときは、進行中のターン、直近のいくつかのターン、直近に打った言葉を見せる。backend が活動の記録と待ち行列から読み、socket で渡す。直近のターンのツールの結果は大きさだけを見せ、本文は見せない。本文を見せるのは、つないでいる間に届いたブロックだけである。
- 打った言葉は、受け付けた時点では独立した発言として見せる。それを渡したターンが終わり、runner がそのターンに渡した出来事を知らせたら、そのターンに結び付けて見せる。結び付きが分からない言葉（記録のきっかけから省かれたものなど）は、受け付けた時刻の位置に独立した発言として見せる。
- 同時につなげるコンソールの数に上限を置かない。どのコンソールにも同じものを流し、どのコンソールから打った言葉も同じく本体に届く。

### 8. ターンは書きかけから流し、書きかけは保存しない

- runner は、Pi の差分から思考と地の文の書きかけを作り、数百 ms ごとに束ねて backend へ送る。オーナーがつないでいなくても送る。runner は、誰がつないでいるかを知らない。
- ツールの呼び出しの引数は書きかけでは送らない。呼び出しが閉じたときに、いまの途中経過として送る。
- backend は書きかけを保存しない。つないでいるコンソールに配る。閉じていないブロックの書きかけはメモリにだけ持ち、後からつないだコンソールにも渡す。ブロックが閉じたら、そのブロックの書きかけを捨てる。コンソールは、同じブロックのいまの途中経過で書きかけを置き換える。
- runner は、ブロックの中の書きかけに連番を付け、前の送信が終わってから次を送る。送れなかった書きかけは送り直さない。backend とコンソールは、先頭か途中が欠けたブロックの書きかけを捨て、そのブロックが閉じるまで書きかけを見せない。欠けた書きかけを全文として見せないためである。
- ターンが終わったと分かったら、backend とコンソールはそのターンの書きかけを捨てる。分かるのは、ターンの終わりの途中経過、ターンの終わりの口、同じエージェントの次のターンの始まりのどれかを受けたときである。サブエージェントが閉じたら、その書きかけも捨てる。
- backend が持つ書きかけは、進行中と分かっているターンの、閉じていないブロックだけである。量に上限を置き、上限を超えたブロックは欠けたものとして扱う。
- 書きかけが欠けても、記録に届いたブロックは活動の記録から読める。記録に届かなかったブロック（途中経過の送信が失敗したもの）は、コンソールにも残らない。backend は、配る速さに追いつかないコンソールの接続を切る。コンソールはつなぎ直し、そのときの様子から描き直す。backend は、遅いコンソールのために書きかけを溜めない。
- 個人のページの流れは、これまでどおりブロック単位である（ADR-0083 の Decision 項 1（記録に残るブロックを、その配置のオーナーだけに届ける））。個人のページで書きかけを流すかは、本 ADR では決めない。

### 9. 寝ている間と止まっている間は、いまの決まりに合わせる

- 寝つく間と寝ている間に打った言葉は、ほかの `now` の出来事と同じく取っておき、起きたときに渡す（[ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md) の Decision 項 3（起きていない間は、出来事を渡さない））。コンソールは、取っておいたことと、本体の眠りの状態と起きる予定を示す。起きる前にオーナーが本体を止めれば、取っておいた言葉もほかの出来事と同じく捨てられ、再開しても渡らない（ADR-0134 の Decision 項 7（止まっている間に届くものは、受け取らない））。
- コンソールは、オーナーが本体を起こす操作を持つ。個人のページの「起こす」と同じ backend の操作であり、同じ条件で受け、同じ条件で断る（[ADR-0091](0091-let-the-owner-wake-a-sleeping-agent.md) の Decision 項 1（起こせるのは `asleep` のときだけ））。
- 元のクラスタの外の住人は、元のクラスタが落ちていても、外のクラスタで backend のコンテナに `exec` できれば、コンソールから起こせる（ADR-0136 の Decision 項 9（家に届かない間の住人は、ADR-0108 の Decision 項 6（家が止まったときの扱いは変えない）のとおりに動く）の、元のクラスタが落ちている間は起こせないという点を置き換える）。止まっている住人の再開は、これまでどおり家からだけである。
- 打った言葉の受け付けの答えが届く前に接続が切れたときは、受け付けたか分からないことを示し、自動では送り直さない。同じ言葉を二重に届けないためである。
- オーナーが本体を止めている間（ADR-0134 の Decision 項 6（家を離れているエージェントは、オーナーが家から止められる））に打った言葉は、受け付けずに断り、止まっていることをコンソールに示す。受けたと答えて黙って捨てることはしない。取り込み口の出来事と同じく受け取らないが（ADR-0134 の Decision 項 7（止まっている間に届くものは、受け取らない））、打った本人がその場にいるので、断ったことを伝える。コンソールからは止めることも再開することもできない。

### 10. 畳み込みと活動の記録は、いまのまま当てる

- `console` の出来事は inline なので、本文は畳んだ後もターンに残る。答えの地の文も畳んだ後に残る（ADR-0015 の Decision「終わったターンを、送る直前に畳む」）。畳み込みの決まり（[ADR-0129](0129-keep-todays-findings-in-turn-text.md)・[ADR-0135](0135-keep-skill-and-memory-reads-in-folded-turns.md)・[ADR-0071](0071-skip-the-fold-request-after-turns-without-tools.md)）は変えない。
- 活動の記録には新しい行を足さない。`console` の出来事は、ほかの出来事と同じくターンのきっかけとして残り、答えの地の文はそのターンの流れに残る（[ADR-0038](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) の Decision 項 1（ターンの結果ときっかけは、runner がターンの終わりの口で知らせる））。

### 守る対象と、失敗したときの倒し方

- 守る対象は、オーナーとして本体のセッションに話しかけられる者の範囲と、ターンの中身（思考、地の文、ツールの引数と結果）を見られる者の範囲である。
- 話しかけて見られるのは、backend のコンテナで `exec` できる者だけである。socket は backend のコンテナの外に出さない。sandbox、Sentinel、receivers からは届かない。
- receivers のプラグインと sandbox は、`console` の出来事を作れない。取り込み口は `console` の名前を断り、sandbox が入れる自分宛ての出来事は `self` になる。
- 有効にする設定が無ければ、socket を作らない。無効の側に倒す。設定があるのに socket を作れなければ、backend は起動しない。
- 止まっている、形が違う、出来事を保存できないときは、打った言葉を受け付けず、理由をコンソールに返す。半端に受け付けない。
- コンソールが描く思考、地の文、ツールの引数と結果、書きかけは、どれも sandbox から来たデータである。コンソールは端末の制御文字を無害化してから描く。
- 書きかけの送り手の `agent` は sandbox の中の名乗りである。backend は書きかけを、進行中と分かっているターンの分だけ、上限の内で持つ。
- backend のコンテナに `exec` できる者の範囲を決めるのは、配置の RBAC である。penelope は RBAC を持たない。

### 本 ADR で決定しないこと

- socket の上の要求と応答の形、書きかけの束ね方と送り方、設定の名前、socket の置き場所（委譲先: [コンソールの仕様書](../console.md)、[sandbox 向けの口の仕様](../sandbox-api.md) の「書きかけ」、[backend の仕様書](../backend.md) の「設定」と「コンソール」、[出来事の仕様書](../events.md) の「コンソールの出来事」、[Pod の形の仕様書](../pod.md) の「volume」と「待ち受け」）
- コンソールの見た目、キー、画面の切り替え方（委譲先: [コンソールの仕様書](../console.md) の「画面」）
- システムプロンプトの英語の文面（委譲先: runner の `systemPrompt`。ADR-0008 の方針に従う）
- 個人のページで書きかけを流すこと（委譲先: 個人のページに書きかけを足すときの新しい ADR。いまの決まりは ADR-0083）
- ssh でコンソールに入ること（委譲先: ssh を足すときの新しい ADR と、配置のリポジトリ）
- コンソールから画像を送ること（委譲先: 必要になったときの新しい ADR）
- コンソールからサブエージェントに話しかけること（委譲先: ADR-0022 を一部置き換える新しい ADR）
- `pods/exec` を誰に許すか（委譲先: 配置のリポジトリ）

## Consequences

良くなること。

- オーナーは、家を開かずに端末から本体に話しかけ、思考と地の文を書かれる途中から読める。家や元のクラスタが落ちていても、外の機械の住人の backend に `exec` できれば、話せて、寝ていれば起こせる。
- 住人は、コンソールからの問いに地の文で答えるだけでよい。家の会話に私的な問いと答えが混ざらない。
- サブエージェントの作業を、本体の文脈を汚さずに横から見られる。
- 新しいコンテナ、ポート、鍵、ログインを足さない。

悪くなること、受け入れること。

- コンソールのやりとりは家の DM の記録に残らない。iPhone アプリと家の画面からは見えない。後から読むには、活動の記録を開く。
- オーナーがコンソールを閉じた後の答えは、活動の記録を開くまで誰にも読まれない。住人はそれを知らない。
- 住人が `console` の出来事に `dm` でも答えれば、同じ答えが 2 か所に届く。システムプロンプトの説明で避けるが、仕組みでは止めない。
- コンソールを有効にした配置では、生成の間、runner が数百 ms ごとに backend へ書きかけを送る。backend への要求は Sentinel を通るので、Sentinel の記録はその分だけ増える。
- backend の中に、メモリだけで持つ状態（閉じていないブロックの書きかけと、つないでいるコンソール）が増える。backend が再起動すると、書きかけは消え、コンソールはつなぎ直す。
- 書きかけは保存しないので、追いつかないコンソールの書きかけは欠ける。閉じたブロックで埋まるまで、書きかけの表示は抜けることがある。
- オーナーであることは、Kubernetes の権限に頼る。`pods/exec` を広く許した配置では、その全員がオーナーとして話せる。
- 寝ている間に打った言葉は、起きるまで答えが来ない。起きる前に止めれば捨てられる。止まっている間は、打っても断られる。
- 送信の念押しの文は、コンソールを有効にしていない配置でも変わる。列挙した出来事の口で送っていないことだけを伝え、地の文が届かないことはシステムプロンプトの説明に任せる。
- runner は、コンソールの有無を backend から得るまで本体のセッションを開かない。backend に届かない間は、もともと出来事も取れないので、新しく止まるものは無い。
- コンソールで受け付けた言葉は、そのターンが終わるまでどのターンに渡ったか分からない。それまでは独立した発言として描かれる。

## Alternatives Considered

- **打った言葉を家の DM として送る**: 記録は家に残るが、答えは `dm` になり、思考に直接つなぐというオーナーの狙いに合わない。オーナーは、`dm` と `reply` は家の道具のままにし、コンソールは思考に直接つなぐ道具にすると決めた。
- **runner に入力の口を作り、Pi のセッションへ直接入れる**: 眠り、停止、夜の切り替え、活動の記録を、待ち行列と別にもう一度扱うことになる。
- **Pod の中の TCP の口にする**: 網の名前空間を共有する sandbox から届き、エージェントがオーナーのコンソールを名乗れる。
- **ssh のサーバーを別のコンテナで動かす**: 鍵とポートと、コンソールのための新しいコンテナが要る。`kubectl exec` なら RBAC で足りる。ssh は後で `ForceCommand` で被せられる。
- **Go で端末の画面を書く**: 型を `packages/contract` と共有できず、Pi と同じ画面の部品も使えない。
- **サブエージェントにも話しかけられるようにする**: オーナーは一度この案を選んだが、見るだけに戻した。ADR-0022 の「本体とだけ話す」を変えずに済む。
- **ブロックが閉じたときだけ流す**: いまの途中経過だけで作れるが、長い思考の間は何も見えない。オーナーは書きかけから流すことを選んだ。
- **runner にもコンソールの有無の設定を持たせる**: backend だけ有効にすると、住人は「返事は道具で送る」と教わったままコンソールの問いを受ける。食い違いを作れないように、指定を backend の 1 つにした。
- **念押しを `console` の出来事があるターンだけ別の文にする**: 受信元の名前の分岐を runner に足すことになる（ADR-0108 の Decision 項 4）。どのターンでも正しい文にそろえた。
- **つないでいる間だけ runner に書きかけを送らせる**: 送る量は減るが、backend から runner へ「いま誰かが見ている」を伝える道が要り、住人に知らせない決まり（項 3）の近くに状態を置くことになる。

## Related ADRs

- Supersedes（一部）: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)（Decision 項 1（本体の共通ベースをターンの流れに沿って組み直す）の「地の文はターンの記録に残るだけで、返事としては届かない」と、項 2（日中の補強はオーナーが印を付けたモデルだけに渡す）の「返事をするなら地の文ではなく `reply` などの送信手段を使う」のうち、`console` の出来事への答え。コンソールを有効にした配置では、`console` の出来事への答えは地の文である）
- Supersedes（一部）: [ADR-0060 答える口は出来事が持ち、送信を試みなければ一度だけ知らせる](0060-answer-through-the-event-source.md)（Decision 項 2（封筒からターンの行まで値を保つ）の、ターンの文は返事として届かないという返事の一般則のうち `console` の出来事への答え。項 3（どの口も試みていなければ、同じターンで一度だけ念を押す）の、知らせが「ターンの文は返事として届いていないこと」を伝える点。知らせは列挙した出来事の口で送っていないことだけを伝える）
- Supersedes（一部）: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)（Decision「守る対象と、失敗したときの倒し方」の、記録はオーナーのログインで読む UI の口からだけ読める点。backend のコンテナで `exec` できることで確かめるコンソールの口も読める。`console` の出来事はきっかけとして残り、新しい行は足さない）
- Supersedes（一部）: [ADR-0136 住人を元のクラスタの外の Kubernetes に置き、身元は元のクラスタの ServiceAccount の token をファイルで渡す](0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md)（Decision 項 9（家に届かない間の住人は、ADR-0108 の Decision 項 6（家が止まったときの扱いは変えない）のとおりに動く）の、元のクラスタが落ちている間は眠っている住人を起こせない点。コンソールを有効にした配置では、外のクラスタで `exec` できれば起こせる。止まっている住人の再開は家からだけのまま。最初にコンソールを有効にする住人の置き場所）
- Related: [ADR-0002 出来事は取り込み口 1 つの待ち行列に入れ、sandbox の runner が取りにいく](0002-one-intake-and-a-runner-that-pulls-events.md)（オーナーの言葉を backend の中の受信元にする。runner には別の入力の口を作らない）
- Related: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md)（コンソールの出来事と地の文の関係を事実として書く）
- Related: [ADR-0010 人は GitHub OAuth で、A2A の送り手は ServiceAccount の token で確かめる](0010-github-oauth-for-people-tokenreview-for-a2a.md)（個人のページのログインは変えない。コンソールは RBAC で確かめる）
- Related: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md)（`console` は inline の受信元で、渡す時は受信元の側が決める）
- Related: [ADR-0014 sandbox の loopback は sandbox に任せ、Pod の中の口は Unix socket だけで待ち受ける](0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)（コンソールの口も Unix socket だけで、backend のコンテナの外に出さない）
- Related: [ADR-0015 終わったターンは、モデルに送る直前に機械的に畳み、セッションの記録は書き換えない](0015-fold-ended-turns-before-they-are-sent.md)・[ADR-0071 ツールを呼ばず地の文も無く終わったターンには、畳む前の頼みを送らない](0071-skip-the-fold-request-after-turns-without-tools.md)・[ADR-0129 今日のうちにまた使う情報を地の文に残すよう、共通のプロンプトで例を挙げて伝える](0129-keep-todays-findings-in-turn-text.md)・[ADR-0135 畳んだターンに skill と記憶の `read` の結果を残す](0135-keep-skill-and-memory-reads-in-folded-turns.md)（畳み込みは変えない。コンソールの問いと答えは畳んだ後も残る）
- Related: [ADR-0022 サブエージェントは runner が非同期に回し、本体とだけツールと自分宛ての出来事でやりとりする](0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md)（変えない。コンソールでもサブエージェントは見るだけ）
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)（寝ている間の言葉は取っておく）
- Related: [ADR-0083 ターンの途中経過は個人のページの活動の記録で流す](0083-stream-turn-activity-on-the-personal-page.md)（個人のページの流れはブロック単位のまま。書きかけはコンソールにだけ流す。Decision 項 1 のオーナーセッションの決まりは個人のページの配信についてのものとして読む）
- Related: [ADR-0091 オーナーは記憶の整理を終えて眠っているエージェントを起こせる](0091-let-the-owner-wake-a-sleeping-agent.md)（コンソールの起こす操作は、個人のページと同じ backend の操作である）
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（コンソールは家を通らず、2 つ目の会話の場でもない。待ち行列とターンの処理に `console` の名前の分岐を足さない）
- Related: [ADR-0134 オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)（`reply` と `dm` は家の道具のまま。止まっている間の言葉は断る）

## References

- [`packages/runner/src/activities.ts`](../../packages/runner/src/activities.ts) の `TurnRecorder.handle`（2026-12-23 確認）: `message_update` のうち `thinking_end`・`text_end`・`toolcall_end` と、`tool_execution_end` だけを途中経過として送る
- `@earendil-works/pi-ai` 1.10.0 の `dist/types.d.ts` の `AssistantMessageEvent`（2026-12-23 確認）: 思考と地の文のブロックは `*_start` で空のまま始まり、`*_delta` で伸び、`*_end` で確定する
- npm の `@earendil-works/pi-tui` 1.10.0（https://www.npmjs.com/package/@earendil-works/pi-tui 、2026-12-23 確認）: 差分で描き直す端末の画面の部品。`@earendil-works/pi-coding-agent` 1.10.0 が同じ版に依存する
- [`packages/runner/package.json`](../../packages/runner/package.json)（2026-12-23 確認）: runner の Pi は 1.10.0
- [`packages/runner/src/prompts.ts`](../../packages/runner/src/prompts.ts) の `systemPrompt`（2026-12-23 確認）: 地の文と記憶の変更は返事として送られず、返事は道具かコマンドで送ると書いている
- [`packages/runner/src/runner.ts`](../../packages/runner/src/runner.ts) の `Runner`（2026-12-23 確認）: ターンの途中に渡された `now` の出来事を steer で入れる
- [`packages/runner/src/answer-reminder.ts`](../../packages/runner/src/answer-reminder.ts) の `AnswerReminder.notice`（2026-12-23 確認）: 念押しはターンに渡した `answer_via` のある出来事を列挙し、ターンの文は返事として届いていないと伝える
- [`packages/runner/src/turn.ts`](../../packages/runner/src/turn.ts) と [`packages/backend/src/record.ts`](../../packages/backend/src/record.ts) の `ActivityRecord`（2026-12-23 確認）: ターンに渡した出来事の `seq` は、`turn_end` の途中経過の後のターンの終わりの口で届く。記録のきっかけは先頭の 20 件までである
- [`packages/runner/src/prompts.ts`](../../packages/runner/src/prompts.ts) の日中の補強層（2026-12-23 確認）: 返事には `reply`・`dm`・`reply_to_agent` などを使い、地の文は送られないと書いている
- [`packages/contract/src/events.ts`](../../packages/contract/src/events.ts) の `BuiltinSource`（2026-12-23 確認）: backend の中の受信元の名前の一覧。[出来事の仕様書](../events.md) の「取り込み口」のとおり、取り込み口はこれらの名前を断る
- [`packages/backend/src/record-stream.ts`](../../packages/backend/src/record-stream.ts) の `streamRecord` と [`packages/backend/src/http.ts`](../../packages/backend/src/http.ts) の Unix socket の待ち受け（2026-12-23 確認）: 個人のページの流れは記録に残した活動を読んで送る。Pod の中の口は Unix socket で待ち受ける
- [`Dockerfile`](../../Dockerfile) の `backend` と [`deploy/kubernetes/base/statefulset.yaml`](../../deploy/kubernetes/base/statefulset.yaml) の `backend` のコンテナ（2026-12-23 確認）: Node の image、読み取り専用のルートのファイルシステム、SQLite と token と鍵の mount
- [Sentinel の設定と記録の仕様](../sentinel-config.md) の「記録」（2026-12-23 確認）: 開いた通信は要求ごとに 1 行を記録する
- Kubernetes「Pods」（https://kubernetes.io/docs/concepts/workloads/pods/ 、2026-12-23 確認）: Pod の中のコンテナは網の名前空間を共有し、localhost で互いに届く
- Kubernetes「Using RBAC Authorization」（https://kubernetes.io/docs/reference/access-authn-authz/rbac/ 、2026-12-23 確認）: `pods/exec` は RBAC で許すサブリソースで、`resourceNames` で Pod を絞れる
- オーナーの決定の記録（非公開、2026-12-22 確認）: 打った言葉を本体のセッションへ直接入れること、地の文で答えること、つないでいるかを住人に知らせないこと、配置ごとに有効にすること、`kubectl exec` と Unix socket で入ること、TypeScript と Pi の端末の部品、サブエージェントは見るだけ、書きかけから流すこと、寝ている間と止まっている間の扱い
