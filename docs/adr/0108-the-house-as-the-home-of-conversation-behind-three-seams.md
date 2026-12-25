# 0108. 家は会話の正であり、接点を 3 つの継ぎ目に限る

- Date: 2026-12-06
- Status: Accepted（一部を [ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md)・[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)・[ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)・[ADR-0141](0141-show-time-limited-access-requests-at-the-house-desk.md) で置き換え）

## Context

家は、[ADR-0074](0074-a-house-server-plugged-in-through-receivers-and-a-cli.md) で「Slack と同じ道で差し込むもの」として入った。同 ADR の Decision 項 3（配置からは、プラグイン・CLI・コネクタの 3 つで差し込む）は「backend と runner は家を知らない。家を使わない配置には、何も出ない」と決め、Consequences は「backend、runner、プロンプトに家のための仕組みは増えない」と書いた。

翌日、[ADR-0078](0078-route-replies-through-the-house.md) が `reply` の届け先を家にし、[ADR-0079](0079-open-resident-pages-from-the-house.md) が `reply` でオーナーと話す配置をすべて家の住人にした。会話の履歴の正は、配置の backend から家に移った。その後の ADR は、家に通知、外出先の会話、立ち絵の在庫、リアクション、人の status を足した。

家は、このリポジトリの package と image であり、ほかの部品と同じ版で出す（ADR-0074 の Decision 項 1（家は、このリポジトリが持つ 1 つのサーバーにする））。一方で、同 ADR の Decision 項 3 は「家は外のサービスなので」と書き、Slack と同じ道を当てた。[ADR-0001](0001-one-pod-with-pi-inside-the-sandbox.md) の Decision「1 つのリポジトリ、言語は 2 つ」は「特定のサービスや受信元に特化した処理は、プラグインとして差し込む形にする。本体に特例を書かない」と決めている。この決まりを家に当てるのかどうかが、はっきりしていない。

家の位置づけが変わったことを言う ADR は無い。[ADR-0091](0091-let-the-owner-wake-a-sleeping-agent.md) は、ADR-0078 の後に「backend と runner は家を知らず」ともう一度書いている。コードは次のとおりである。

- runner は家を知っている。`reply` と `react` は家へ送る道具で、CLI `house` と立ち絵の描き手も家を呼ぶ。家の設定が無い配置の `reply` は、送らずに失敗を返す。システムプロンプトは、家との接続の有無で文が変わる。
- receivers の本体が接続の種類のプラグインに渡す口（`ConnectionIO`）に、家の機能の名前の口が 5 つある。写真用の status、着替えの記録、たんすの一覧、見本、オーナーの起床である。Slack のプラグインは、この 5 つのどれも使わない。
- backend の取り込み口の socket にあるプラグイン用の口は、名前に `House` を持つ型を使う。たんすの一覧は、家の上限の値に収まるときだけ作る。
- `packages/contract` では、status・たんす・sandbox 向けの口・UI 向けの API の型のファイルが、家の型のファイルを import している。気分の顔の型は `HouseExpression` である。

家に機能を 1 つ足すたびに、receivers の本体、backend のプラグイン用の口、contract の土台が動いている。外のサービスを差し込むための置き場に、penelope の部品の機能を載せ続けているためである。家の機能をどこに置くかを測る物差しが無い。

一方で、backend の待ち行列と runner のターンの処理は、家が入った後も受信元の名前で分岐していない。答える口は封筒の欄で表し（[ADR-0060](0060-answer-through-the-event-source.md)）、畳む前の頼みの例外は受信元を問わない条件にし（[ADR-0071](0071-skip-the-fold-request-after-turns-without-tools.md)）、ターンを始めない配送は汎用の `delivery` として足した（[ADR-0104](0104-carry-events-with-other-turn-input.md)）。

オーナーは、家を配置の前提と認めたうえで、家との接点を少数の名前の付いた場所に絞ると決めた。`reply` を家から切り離すことはしない。家は外のサービスではなく penelope の部品なので、プラグインの決まりに例外を足すのではなく、部品どうしのつなぎ方として決める。

ここで使う言葉は次のとおりである。

- **外のサービス**: このリポジトリの外にあり、penelope が形を決められないもの。Slack、GitHub、Alertmanager などである。配置には、プラグインとコネクタで差し込む。差し込むものは、無くても配置のほかの働きが変わらない。
- **部品**: このリポジトリが package と image として持ち、同じ版で出すもの。backend、runner、receivers、Sentinel、家などである。
- **前提**: その部品が置かれていないと、配置の働きの 1 つが成り立たないこと。家は、`reply` でオーナーと話すことの前提である。
- **継ぎ目**: 部品が、別の部品の名前・型・上限・機能を知ってよい場所。名前を付け、数を限る。この ADR では、配置の側が家を知ってよい場所を指す。
- **配置の側**: 1 つの配置を作る部品。backend、runner、receivers、個人のページ、それらが共有する `packages/contract` の型である。
- **家の側**: 家のサーバー、家の画面、iPhone アプリ。家そのものなので、継ぎ目の決まりは当てない。

## Decision

適用範囲は、配置の側と家の境目である。家の中の決まり、家が正として持つもの、`reply` の届け先、家と配置の間の HTTP の契約は変えない。エージェントとオーナーから見える振る舞いも変えない。

### 1. 家は会話の正であり、`reply` でオーナーと話す配置の前提である

- 家は外のサービスではない。penelope の部品である。
- 決まりは 2 本である。外のサービスと受信元に固有の処理は、プラグインとして差し込む（ADR-0001 の Decision「1 つのリポジトリ、言語は 2 つ」のまま）。部品どうしは、名前の付いた継ぎ目と `packages/contract` の型でつながる。runner と backend が sandbox 向けの口でつながるのと同じである（[ADR-0002](0002-one-intake-and-a-runner-that-pulls-events.md) の Decision「runner が取りにいく」）。どちらの決まりにも例外を置かない。
- 家は部品なので、プラグインの決まりの対象ではない。家との継ぎ目は項 2 が決める。
- `reply` でオーナーと話す配置は家に住む（ADR-0079 の Decision 項 3（`reply` でオーナーと話す配置は家に住む））。会話の履歴の正は家にある。
- `reply` は家の道具である。届け先は家が決める（ADR-0078 の Decision 項 1（家が発言時の居場所で届け先を決める）のまま）。
- 汎用の「答える仕組み」は、封筒の `answer_via` である（ADR-0060 の Decision 項 1（出来事を作る側が答える口を付ける））。`reply` の上に、会話の出口の抽象は足さない。2 つ目の会話の場が実際に来たときに、その ADR で考える。
- runner とシステムプロンプトは、家を事実として知ってよい。プロンプトに書くのは、`reply` がどこへ届くかという事実だけである（[ADR-0008](0008-prompts-state-facts-and-leave-the-how.md) のまま）。

### 2. 配置の側が家に触れるのは 3 つの継ぎ目だけ

| 継ぎ目 | 場所 | 通るもの |
| --- | --- | --- |
| 入る向き | receivers の家のプラグイン（`packages/receivers/src/plugins/` の家のファイル） | 家からの出来事を封筒にして取り込み口へ送る。status と持ち物の写しを家の形にして家へ送る。オーナーの起床を中継する |
| 出る向き | sandbox の中の家のクライアント 1 つ | `reply`・`react`・CLI `house`・描き手が、同じ 1 つのクライアントで家を呼ぶ |
| 形 | `packages/contract` の家のファイル | 家の API の型、家の上限、家の機能の名前 |

- この 3 つの外に、家の名前の型、家の上限、家の機能の名前を置かない。
- 出る向きの継ぎ目は、sandbox の中で家を呼ぶものが通る 1 つのクライアントである。`reply` と `react` は runner の道具で、CLI `house` と描き手は runner のターンの処理とは別のプロセスである。どれも同じクライアントを通る。クライアントをどの package に置くかは決めない。
- 出る向きの継ぎ目の通信は Sentinel を通る。家への登録と使い方の文書は、コネクタとして配置の設定に残る（ADR-0020 の Decision「コネクタは登録と文書の組」）。
- 入る向きの継ぎ目は、接続の種類のプラグインである（ADR-0028 の Decision 項 1（外へ接続を張る種類のプラグイン））。配置の設定で有効にする点は変えない。

### 3. backend は家を知らない

- backend が receivers のプラグインに見せる口は 4 種類である。出来事の取り込み、確定済みの状態と持ち物（status、たんす、見本）の読み口、heartbeat に載せる様子の預かり（[ADR-0073](0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md) の Decision 項 2（プラグインは、heartbeat に載せる様子を預けられる））、オーナーの起床（ADR-0091 の Decision 項 2（個人のページと家から同じ操作を呼ぶ））である。
- 読み口は、誰が読んでも同じ中立の形を返す。backend は、どのプラグインが何のために読むかを知らない（ADR-0073 の Decision 項 1（プラグインは、本体の status を読める）の決まりを、持ち物の読み口にも当てる）。
- 家の上限に合わせて切ること、家の形に組むことは、家のプラグインの仕事である。
- receivers の本体は、家の語彙を持たない。本体がプラグインに渡す口は、どのプラグインにも同じ意味を持つものに限る。
- `packages/contract` の土台（出来事、status、たんす、sandbox 向けの口、UI 向けの API の型）は、家のファイルを import しない。import の向きは、家のファイルから土台への一方向である。
- 配置と家が共有する語彙は、家の名前の無い場所に置く。表情の 9 種がこれに当たる。

### 4. 待ち行列とターンの処理は、受信元の名前を知らない

- backend の待ち行列と runner のターンの処理が名前で見分ける受信元は、制御の出来事（`control`）と、backend が中で作る heartbeat・wake だけである。家、Slack、A2A、そのほかの受信元の名前では分岐しない。
- 受信元ごとの違いは、封筒の欄で表す。いつ渡すかは `delivery`（[ADR-0013](0013-event-contents-in-sources-and-summaries-in-turns.md) の Decision「渡す時は受信元の側が出来事ごとに決める」、ADR-0104 の Decision 項 1（同じ取り込み口に、開始の理由にならない配送を加える））、答える口は `answer_via`（ADR-0060）で表す。
- 新しい扱いが要るときは、受信元を問わない条件か、封筒の新しい欄で足す。受信元の名前の例外は足さない（ADR-0071 の Decision「受信元ごとの例外は持たない」）。
- この決まりは家にも当てる。家が配置の前提であっても、待ち行列とターンの処理は家の名前を知らない。
- ターンの入力の行の形（[ADR-0017](0017-turn-input-as-json-lines-in-events.md)、[ADR-0029](0029-slack-events-inline-drawn-as-channels-and-threads.md)）は、この項の対象ではない。

### 5. 家を使わない配置を認める

- 家の設定を持たない配置は動く。継ぎ目の先の部品が置かれていない配置である。その配置は、`reply` で届く先を持たない。`reply` は送らずに失敗を返し、システムプロンプトは家との接続が無いことを事実として伝える。
- その配置は、オーナーと Slack と A2A で話す。家を使わない配置のために、`reply` の別の届け先は作らない。

### 6. 家が止まったときの扱いは変えない

- 家が止まると、部屋でも 1 対 1 でも発言できない。`reply` は送らずに失敗を返し、別の届け先へ送り直さない（ADR-0078 の Decision 項 4（認証した送信者の発言だけを受け、誤った相手に送らない）と Consequences のまま）。
- 各配置のセッション、記憶、Slack、A2A は、家に依らずに動く。

### 守る対象と、失敗したときの倒し方

- 守る対象は、鍵の線と、家を知らない部品の線である。
- 出る向きの継ぎ目は、本物の token を持たない。sandbox にあるのはサロゲートで、Sentinel が差し替える（ADR-0074 の Decision 項 5（住人は、設定の一覧と差し替えられる確かめ方で確かめる））。家のクライアントを 1 つにしても、この線は変えない。
- 入る向きの継ぎ目が使う backend の口は、取り込み口の socket にある。socket は sandbox に mount しない（[ADR-0002](0002-one-intake-and-a-runner-that-pulls-events.md) の Decision「基本の受信元は backend の中、それ以外は receivers」）。
- backend の読み口が返すのは、確定済みのものだけである。持ち物は、コミット済みの版から読む。読み口を中立にしても、読める者の範囲は広げない。
- 家の設定が無い、家に届かない、送信者を確かめられないときは、送らずに失敗を返す。Slack やほかの口へ自動で倒さない。

### いまのコードを従わせる間に守ること

- この ADR の時点で、コードは項 2 と項 3 を満たしていない（Consequences の「いまのコードとの差」）。
- 差は、振る舞いと、家と配置の間の HTTP の契約を変えない変更で埋める。
- 埋め終わる前でも、継ぎ目の外に家の名前を新しく足さない。

### 本 ADR で決定しないこと

- 家の冗長化と、家が止まったときに Slack へ倒すか（委譲先: 必要になったときの新しい ADR）
- 2 つ目の会話の場と、会話の出口の抽象（委譲先: 2 つ目の会話の場を足すときの新しい ADR）
- 家の ADR（ADR-0074、[ADR-0075](0075-rooms-where-speech-starts-turns-of-awake-residents.md)、ADR-0078、[ADR-0087](0087-show-resident-profiles-with-owner-only-details.md)）を、いまの決まり 1 本に書き直すこと（委譲先: [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)）
- backend に足してよいものの条件、`/memory/avatar/` を仕組みが書く領域とするか（ADR-0120 で、書かないと決めた）、道具と CLI の分け方、立ち絵が部品をまたぐ境目（委譲先: それぞれの新しい ADR。いまの決まりは [ADR-0001](0001-one-pod-with-pi-inside-the-sandbox.md)、[ADR-0006](0006-memory-kept-compatible-without-checks-committed-outside.md)、[ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md)、[ADR-0096](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)）
- 継ぎ目の中のファイルの分け方、家のクライアントを置く package、読み口の形、型の名前（委譲先: [アーキテクチャの文書](../architecture.md) の「家との 3 つの継ぎ目」、[出来事の仕様書](../events.md) の「取り込み口」、[receivers の仕様書](../receivers.md) の「プラグインの内側の契約」、[家の仕様書](../house.md)）

## Consequences

- 決まりが 2 本になり、どちらにも例外が無い。外のサービスを足すときはプラグインにし、部品を足すときは継ぎ目と contract の型を決める。
- 家に機能を足すときに触る場所が決まる。家の側、家のプラグイン、sandbox の中の家のクライアント、contract の家のファイルである。receivers の本体、backend のプラグイン用の口の形、contract の土台は動かない。
- 2 つ目の接続のプラグインが backend から状態や持ち物を読むときも、同じ読み口を使える。
- ADR の文とコードの食い違いが消える。「backend は家を知らない」は残り、「runner は家を知らない」は取り下げる。
- 一方で、家が止まると `reply` は届かない。家は 1 つのプロセスのままである。この弱さを、家を前提と認めることで受け入れる。
- sandbox の中の家のクライアントは、家の API を知る。家のエージェント用の API が変わると、クライアントとそれを使う道具が変わる。
- 何が部品で、何が外のサービスかを見分ける必要がある。見分ける線は、このリポジトリが package と image を持ち、同じ版で出すかどうかである。
- 家のプラグインが太る。家の上限に収めるための読み分けと切り詰めを、backend ではなくプラグインが持つ。
- 会話の出口の抽象を足さないので、2 つ目の会話の場が来たときは、`reply` の届け先を決め直す ADR が要る。

いまのコードとの差は次のとおりである。どれも、この ADR より前に入った。

- receivers: `packages/receivers/src/plugin.ts` の `ConnectionIO` に、`readPhotoStatus`・`readOutfitChanges`・`readWardrobeCatalog`・`readWardrobeSample`・`wakeByOwner` がある。`packages/receivers/src/intake.ts` が、その読みと検証を持ち、`HouseWardrobeCatalog` と `HOUSE_WARDROBE_CATALOG_MAX_BYTES` を使う。
- backend: `packages/backend/src/intake.ts` の `intakeHandler` が `HousePhotoStatus` を使う。`packages/backend/src/wardrobe.ts` の `Wardrobe` が `HouseWardrobeView` と `HouseWardrobeCatalog` を組み、`HOUSE_WARDROBE_CATALOG_MAX_BYTES` を超える一覧を作らない。`packages/backend/src/sleepiness.ts` の `Sleepiness` は、気分の顔に `HouseExpression` を使う。活動の記録の種類に `house_reply` がある。
- contract: `status.ts`・`wardrobe.ts`・`sandbox.ts`・`ui.ts` が `house.ts` を import する。`AgentStatus` の `mood_face` の型は `HouseExpression` である。
- runner: 家への HTTP の送り方が 3 つある。`packages/runner/src/house.ts` の `postHouseAction`（`reply` と `react`）と `runHouse`（CLI）、`packages/runner/src/drawer.ts` の `Drawer` である。
- 個人のページと `packages/avatar` も、表情に `HOUSE_EXPRESSIONS` を使う。

## Alternatives Considered

- **A. 家を完全に切り離す**: 会話の正を各配置の backend に戻す案。ADR-0078・ADR-0079・[ADR-0080](0080-connect-the-iphone-app-to-the-house.md)・[ADR-0085](0085-share-house-unread-and-notify-addressed-speech.md)・[ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md) を巻き戻すことになる。オーナーが同じ相手の言葉を 2 つの画面で読む問題（ADR-0078 の Context）が戻る。
- **B. `reply` を「会話の出口」の抽象にし、家を実装の 1 つにする**: 実装が 1 つしかない抽象が 1 層増える。答える口を選ぶ仕組みは `answer_via` がすでに持っていて、役割が重なる。
- **プラグインの決まりに「家だけの例外」を足す**: ADR-0001 の決まりに例外が 1 つできると、次の例外の先例になる。家はこのリポジトリの部品であり、外のサービスの例外と呼ぶのは実態にも合わない。
- **C. 家を前提と認め、接点を名前の付いた継ぎ目に絞る**（採用）: 振る舞いと契約を変えずに、家の語彙の置き場だけを決められる。

## Related ADRs

- Superseded by（一部）: [ADR-0141 期限付きの許可の申請は家の窓口でも見せて知らせ、答えは手元の道具に限る](0141-show-time-limited-access-requests-at-the-house-desk.md)（Decision 項 2（配置の側が家に触れるのは 3 つの継ぎ目だけ）の入る向きと項 3（backend は家を知らない）の読み口に、申請の写しを加える）。

- Superseded by（一部）: [ADR-0139 オーナーは自分のエージェントを部屋へ移し、寝かせられる](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)（Decision 項 2（配置の側が家に触れるのは 3 つの継ぎ目だけ）の入る向きと項 3（backend は家を知らない）のプラグイン用の口に、オーナーが寝かせる要求を加える）。
- Superseded by（一部）: [ADR-0134 オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)（Decision 項 1（家は会話の正であり、`reply` でオーナーと話す配置の前提である）の配置が家に住むことと `reply` だけが家の道具であること。項 2（配置の側が家に触れるのは 3 つの継ぎ目だけ）・項 3（backend は家を知らない）・項 4（待ち行列とターンの処理は、受信元の名前を知らない）・項 5（家を使わない配置を認める）に、`dm`、オーナーによる停止と再開の中継、backend が中で作る再開の出来事を加える）。
- Superseded by（一部）: [ADR-0132 家の MCP の道具は、置いた部屋にいるエージェントだけが使える](0132-offer-house-mcp-tools-only-in-their-rooms.md)（Decision 項 2（配置の側が家に触れるのは 3 つの継ぎ目だけ）の出る向きで、家固有の API は一つのクライアントに限り、MCP は Pi の汎用クライアントを使う）。

- Related: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（「本 ADR で決定しないこと」の、家の ADR の書き直し）
- Supersedes（一部）: [ADR-0074 家は居場所と会話を持つ 1 つのサーバーにし、receivers のプラグインと CLI で差し込む](0074-a-house-server-plugged-in-through-receivers-and-a-cli.md)（家を外のサービスとして Slack と同じ道で差し込む、という位置づけ。Decision 項 3（配置からは、プラグイン・CLI・コネクタの 3 つで差し込む）の「家は外のサービスなので」と、「backend と runner は家を知らない」のうち runner の部分と、「家を使わない配置には、何も出ない」。Consequences の「backend、runner、プロンプトに家のための仕組みは増えない」。backend が家を知らない点と、プラグイン・CLI・コネクタを配置の設定で有効にする点は維持する。CLI `house` も残す）。
- Supersedes（一部）: [ADR-0091 オーナーは記憶の整理を終えて眠っているエージェントを起こせる](0091-let-the-owner-wake-a-sleeping-agent.md)（Decision 項 2（個人のページと家から同じ操作を呼ぶ）の「backend と runner は家を知らず」のうち runner の部分。起床の中継と、backend が家を知らない点は維持する）。
- Supersedes（一部）: [ADR-0073 receivers のプラグインは本体の status を読み、heartbeat に載せる様子を預けられる](0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md)（Decision 項 1（プラグインは、本体の status を読める）の読み口の範囲を、確定済みの持ち物に広げる。「backend は、どのプラグインが何のために読むかを知らない」は維持し、持ち物の読み口にも当てる）。
- Related: [ADR-0001 1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md)（Decision「1 つのリポジトリ、言語は 2 つ」のプラグインの決まりは変えない。この決まりを当てるのは外のサービスと受信元であり、家は部品なので対象ではないことを、本 ADR がはっきりさせる）
- Related: [ADR-0078 `reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md)（`reply` の届け先と、家に届かないときの倒し方は変えない）
- Related: [ADR-0079 会話する配置は家に住み、承認は家で答え、個人のページは家から開く](0079-open-resident-pages-from-the-house.md)（Decision 項 3（`reply` でオーナーと話す配置は家に住む）は変えない。家を使わない配置は `reply` でオーナーと話さない）
- Related: [ADR-0060 答える口は出来事が持ち、送信を試みなければ一度だけ知らせる](0060-answer-through-the-event-source.md)（汎用の答える仕組み）
- Related: [ADR-0071 ツールを呼ばず地の文も無く終わったターンには、畳む前の頼みを送らない](0071-skip-the-fold-request-after-turns-without-tools.md)・[ADR-0104 他の出来事で始まるターンにだけ同乗する配送を加える](0104-carry-events-with-other-turn-input.md)（受信元の名前を知らない形の手本）
- Related: [ADR-0002 出来事は取り込み口 1 つの待ち行列に入れ、sandbox の runner が取りにいく](0002-one-intake-and-a-runner-that-pulls-events.md)・[ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md)（取り込み口と `delivery`）
- Related: [ADR-0017 ターンの入力は 1 行 1 件の JSON を `<events>` で囲み、1 件の型を契約にする](0017-turn-input-as-json-lines-in-events.md)・[ADR-0029 Slack の出来事はターンに inline で載せ、前のターンからの変化をチャンネルとスレッドの形で描く](0029-slack-events-inline-drawn-as-channels-and-threads.md)（ターンの入力の行の形は変えない）
- Related: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md)
- Related: ADR-0020 コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す・ADR-0028 Slack は receivers のプラグインが Socket Mode で受け、つなぎ直しのたびに最近の発言を取り直す（コネクタと、接続の種類のプラグイン）
- Related: [ADR-0096 立ち絵は sandbox の描き手がモデルを回さずに描き、在るべき在庫に近づける](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)・[ADR-0103 自分の発言に付いたリアクションだけをエージェントに届ける](0103-deliver-reactions-to-the-speaking-agent.md)（出る向きの継ぎ目を通る描き手と `react`）
- Related: [ADR-0092 服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)・[ADR-0097 カメラは家から立ち絵を受け取り、撮った絵と捨てた絵を家に知らせる](0097-serve-the-camera-from-the-house.md)・[ADR-0099 家は全服・全ポーズの名前と見本の参照を status とは別に受け取る](0099-send-a-wardrobe-catalog-separately-from-status.md)（家のプラグインが読む持ち物。家へ届けるものは変えない）
- Related: [ADR-0080 iPhone アプリは家に接続し、家から通知する](0080-connect-the-iphone-app-to-the-house.md)・[ADR-0085 家は未読を共有し、1 対 1 と本人宛ての発言を知らせる](0085-share-house-unread-and-notify-addressed-speech.md)・[ADR-0090 一緒に出かけている本人とエージェントは外出先の会話で話す](0090-route-companion-speech-to-an-outing-conversation.md)（会話の正が家にあることを前提にした決定）
- Related: [ADR-0075 家では住人は多くても 1 つの部屋にいて、部屋の発言は同じ部屋の起きている住人のターンを始める](0075-rooms-where-speech-starts-turns-of-awake-residents.md)・[ADR-0087 住人のプロフィールに最後の表情を出し、外出中の詳しい様子はオーナーだけに見せる](0087-show-resident-profiles-with-owner-only-details.md)（家の中の決まり。変えない）
- Related: [ADR-0006 記憶は `/memory` の形を保ち、検査をやめ、コミットだけを sandbox の外で行う](0006-memory-kept-compatible-without-checks-committed-outside.md)・[ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)（「本 ADR で決定しないこと」の、いまの決まり）
- Related: [ADR-0120 たんすとポーズの案は記憶から出し、backend が SQLite と記憶の外の見本で持つ](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)（「本 ADR で決定しないこと」の、`/memory/avatar/` を仕組みが書く領域とするか。仕組みは書かない、と答えた）。
- Related: [ADR-0121 オーナーと許したほかの配置も、エージェントのたんすに服を足せる](0121-let-the-owner-and-allowed-agents-add-outfits.md)（ほかの配置からたんすに服を足す口は、家を通さず、継ぎ目を変えない）。

## References

- `packages/runner/src/tools.ts` の `backendTools`（`reply` と `react`）、`packages/runner/src/house.ts` の `houseConnection`・`postHouseAction`・`runHouse`、`packages/runner/src/drawer.ts` の `Drawer`、`packages/runner/src/prompts.ts` の `systemPrompt`（2026-12-06 確認）: runner が家を呼ぶ 3 つの送り方、家の設定が無いときの `reply` の失敗、家との接続の有無で変わるプロンプトの文
- `packages/receivers/src/plugin.ts` の `ConnectionIO`、`packages/receivers/src/intake.ts` の `readPhotoStatus`・`readOutfitChanges`・`readWardrobeCatalog`・`readWardrobeSample`・`requestOwnerWake`、`packages/receivers/src/plugins/` の家のプラグインと Slack のプラグイン（2026-12-06 確認）: 本体が渡す口と、それを使うプラグイン
- `packages/backend/src/intake.ts` の `intakeHandler`、`packages/backend/src/wardrobe.ts` の `Wardrobe`、`packages/backend/src/sleepiness.ts` の `Sleepiness`、`packages/backend/src/sandbox-api.ts` の活動の記録の種類（2026-12-06 確認）: backend が使う `House` の名前の型と上限
- `packages/contract/src/` の `status.ts`・`wardrobe.ts`・`sandbox.ts`・`ui.ts`・`events.ts`・`house.ts` の import（2026-12-06 確認）: 土台のファイルから家のファイルへの import。`events.ts` は import しない
- `packages/backend/src/queue.ts` の `Queue` と `packages/runner/src/runner.ts` の `Runner`（2026-12-06 確認）: 名前で見分ける受信元は `control` と、heartbeat・wake だけである
- [出来事の仕様書](../events.md) の「取り込み口」、[receivers の仕様書](../receivers.md) の「プラグインの内側の契約」と「家のプラグイン」、[家の仕様書](../house.md) の「エージェント用 API」（2026-12-06 確認）
- オーナーの決定の記録（非公開、2026-12-06 確認）: 家を前提と認めて接点を絞る案を選び、完全に切り離す案と、会話の出口の抽象を足す案を採らなかった
