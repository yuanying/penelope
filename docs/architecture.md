# penelope のアーキテクチャ

部品の境目と、変えない決まり（芯）を 1 枚で読むための文書である。
決めた理由は [ADR](adr/README.md) に、口や型の形は各仕様書にある。ここには要約だけを書く。本文の 4 桁の番号は ADR の番号である。

家との境目は [ADR-0108](adr/0108-the-house-as-the-home-of-conversation-behind-three-seams.md) が決めた。
「ADR-0108 が決めた線」と書いた所には、コードがまだ従っていないものがある。その差は ADR-0108 の Consequences にある。

具体的なホスト名や配置ごとの値は、配置のリポジトリにだけ書く。

## 一言で

penelope は、1 人のオーナーのために 1 本の長いセッションで動き続ける Coding Agent である。

- Pi Coding Agent を、基本の道具ごと sandbox の中で動かす。
- sandbox から外へ出る通信は、すべて Sentinel を通る。本物の鍵は Sentinel だけが持つ。
- 出来事は backend の 1 つの取り込み口に集まり、sandbox の runner が取りにいく。
- 記憶は git の Markdown として育つ。エージェントは毎晩眠り、夜の間に記憶を整理して新しいセッションに切り替える。
- オーナーとの会話は、複数のエージェントと人が住む「家」で行う。

## 言葉

| 言葉 | 意味 |
| --- | --- |
| 配置 | 1 人のエージェントを動かす 1 つの Pod。backend・Sentinel・sandbox・receivers の 4 コンテナ |
| 出来事 | エージェントに届くもの 1 件。オーナーの発言、Slack の発言、webhook、予約した時刻、ほかのエージェントからの頼みなど |
| 封筒 | 出来事の共通の形。受信元、ID、時刻、要約、中身と、任意の `delivery`・`answer_via` |
| 受信元 | 出来事を作った所の名前（`source`）。backend の中にあるものと、receivers のプラグインがある |
| 取り込み口 | backend が出来事を受ける 1 つの口。backend と receivers だけが見える Unix socket にある |
| 家 | 部屋、住人の居場所、会話を持つ 1 つのサーバー。複数の配置がつながる |
| 個人のページ | 配置ごとの Web UI。記憶、活動の記録、設定を扱う。会話は持たない |
| 外のサービス | このリポジトリの外にあるもの。Slack、GitHub、Alertmanager など。プラグインとコネクタで差し込む |
| 部品 | このリポジトリが package と image として持ち、同じ版で出すもの。backend、runner、receivers、Sentinel、家など |
| 継ぎ目 | 部品が、別の部品の名前・型・上限・機能を知ってよい場所。配置の側が家を知ってよい継ぎ目は 3 つに限る |

## 芯

ADR を通して変わらない決まりは、次の 12 個である。新しい機能は、この 12 個を曲げない置き場を選ぶ。

| # | 芯 | 支える ADR |
| --- | --- | --- |
| 1 | Pi ごと sandbox の中で動かす。道具はそのまま使い、絞るのは網の宛先だけにする | 0001、0011、0014、0030、0062 |
| 2 | backend は考えない。道具も実行しない。考えることと道具の実行は sandbox にある | 0001、0002、0006、0038 |
| 3 | 取り込み口は 1 つ、封筒は 1 つ。backend は中身の形を知らない。runner が取りにいく。待ち行列とターンの処理は、受信元の名前を知らない | 0002、0013、0017、0060、0071、0104、0108 |
| 4 | sandbox の外向きは Sentinel の 1 本。本物の鍵は sandbox に見せない | 0003、0004、0014、0020、0025、0054 |
| 5 | プロンプトは事実と環境だけを書く。守る線は、文ではなく仕組みで守る | 0008 |
| 6 | 記憶は本人のもの。git の Markdown で、検査をせず、コミットだけを sandbox の外でする | 0006、0049、0056〜0058、0120 |
| 7 | 本体のセッションは 1 本。眠りで切り替え、終わったターンは畳む | 0007、0015、0044、0050〜0052、0069、0071、0077 |
| 8 | 外のサービスと受信元に固有のものは、プラグインにする。部品どうしは、名前の付いた継ぎ目と contract の型でつながる。コードはキャラクターに依存させない | 0001、0023、0028、0039、0042、0073、0108 |
| 9 | 正は 1 か所に置き、ほかは写しにする。命令の列ではなく、状態を比べて追いつく | 0068、0069、0072、0096、0107、0115 |
| 10 | 失敗は閉じる側に倒す。設定の誤りでは起動しない。半端に届けない | 各 ADR の「守る対象と、失敗したときの倒し方」 |
| 11 | オーナーから見た相手は本体 1 人。答えるか、いつ寝るか、どこにいるかは本人が決める | 0022、0031、0060、0069、0115 |
| 12 | 版の混在は「足すだけ」で通し、戻し道は持たない | 0026、0090、0097、0104 |

決まった例外は次のとおりである。

- 芯 4: 自分で作った VM への ssh の鍵は、エージェントが HOME に自分で作る（0021）。
- 芯 4: オーナーのノードに入る期限付きの許可では、申請ごとの使い捨ての ssh の鍵を sandbox のメモリの上に置く（0138）。
- 芯 9: 立ち絵の一回限りの注文は、家が受付順に持つ（0098）。
- 芯 11: 同行中のエージェントは本人の入室で一緒に入る（0089）。オーナーは、記憶の整理を終えて眠っているエージェントを起こせる（0091）。
- 芯 12: 家と配置の間の同期は互換を持たない。家を先に、配置を後に上げ、版が合わない間は同期が止まる（0114）。

## 全体の形

```text
配置（1 人のエージェント = 1 つの Pod、4 コンテナ）

  外の受信元 ──▶ receivers ──出来事──▶ backend ◀──取りにいく── sandbox（runner と Pi）
  sandbox ──外向きはすべて──▶ sentinel ──▶ モデルの API、外のサービス、家

家（複数の配置がつながる 1 つのサーバー）

  人 ──家の Web、iPhone アプリ──▶ 家
  家 ◀──入る向きの継ぎ目── receivers の家のプラグイン
  家 ◀──出る向きの継ぎ目── sentinel ◀── sandbox の中の家のクライアント
```

- receivers はプラグインを載せる。プラグインは、家、Slack、GitHub、Alertmanager である。
- backend は、取り込み口と待ち行列、SQLite、`/sources`、`/memory` のコミット、たんすとポーズの案、個人のページの API、A2A の受け口、ほかの配置が服を足す口を持つ。
- sandbox は、runner、Pi、開発の道具、`/memory`（git の Markdown）を持つ。
- sentinel は、通信を素通しで記録し、選んだホストだけ鍵を差し替える。
- 家は、部屋と居場所、会話（部屋、DM、外出先）、既読、リアクション、人の status、外出（位置と同行）、立ち絵の在庫と注文、端末と通知を持つ。
  端末の資格・Web セッション・APNs の登録は `devices.ts`、位置・位置の届け待ち・同行の記録は `outings.ts` が持つ。
  `house.ts` は移行順を決め、入退室や発言と各機能の更新を同じトランザクションにまとめる。
  エージェントへの届け待ちは、種類ごとに `deliveries.ts` の `DeliveryQueue`（`acknowledge` と `pending`）の形を持つ。
  `sync` はそれを決まった順に回し、種類を付けた 1 本の一覧に並べる。枠（`HOUSE_DELIVERIES_MAX`）を分けるのは `syncDeliveries` の 1 か所である（0114）。
  例外は起床の頼み（`wakes.ts`）である。メモリにあってトランザクションで戻らないので、`sync` が書く前に一覧の先頭の枠を 1 つ取り、同期が成功してから忘れる。

Pod の中の口（取り込み口、sandbox 向けの口、コンソールの口）は、Unix socket だけで待ち受ける（0014、0137）。コンソールの口の socket は backend のコンテナの外に出さず、オーナーは `kubectl exec` で入って使う。承認とともに足す Sentinel の管理口（0005。未実装）も同じにする。
Pod の外から呼ばれる口は、receivers の webhook の受け口と、backend の個人のページの API と A2A の受け口と、ほかの配置が服を足す口である。形は [pod.md](pod.md) にある。

## 部品と責務

| 部品 | 場所 | 持つもの | 持たないもの |
| --- | --- | --- | --- |
| Sentinel | `cmd/sentinel/`・`internal/`（Go） | sandbox の UID の外向きの中継、登録したホストの TLS の終端、サロゲートから本物の鍵への差し替え、通信の記録 | 出来事、ターン、家の意味。サービスの名前 |
| backend | `packages/backend` | 取り込み口と待ち行列、コンソールの口、`/sources`、中の受信元（予約、A2A、自分宛て、裏の仕事、制御、heartbeat、wake、たんす、コンソール）、本体の状態（眠り、眠気、気分、いまの服）、`/memory` のコミット、記憶の閲覧と保存、活動の記録、A2A の Task、モデルの設定、たんすとポーズ | 会話、部屋、リアクション、立ち絵の在庫。出来事の中身の形。ターンの実行とプロンプト。家の名前（ADR-0108 が決めた線） |
| runner | `packages/runner` | Pi のセッションを回す処理、ターンの入力の形、すべてのプロンプト、畳み込み、本体の道具、サブエージェント、裏の仕事、夜の 4 段、描き手を子プロセスとして起こすこと、記憶評価 | 待ち行列、眠りの判定、コミット、本物の鍵 |
| コンソール | `packages/console` | backend のコンテナで動く端末の画面、本体への入力と起床、ターンと書きかけの表示 | 出来事の受け付けと記録、サブエージェントへの入力 |
| sandbox の CLI | `packages/sandbox-tools` | `house`、`wardrobe`、`ask-agent`、`x-search` | ターン、セッション、鍵の差し替え |
| 描き手 | `packages/drawer` | 立ち絵の在庫の不足と注文を見て描き、家に置く別のプロセス。切り抜きの Python | ターン、モデル、出来事 |
| receivers | `packages/receivers` | 設定、webhook の口、取り込み口への送信、`source` を付けること、プラグイン（webhook と接続の 2 種類） | 出来事の中身の解釈、永続する状態。本体は家の語彙を持たない（ADR-0108 が決めた線） |
| 家 | `packages/house` | 「全体の形」に挙げた、家が持つもの | エージェントの status と服の正（写しだけを持つ）、ターンの中身、記憶 |
| contract | `packages/contract` | 部品の間の型、両側が確かめる上限と形 | 実装 |
| 個人のページ | `packages/web` | 記憶、活動の記録、今の様子、予約、設定の画面 | 会話 |
| 家の画面 | `packages/house-web` | 家の Web の画面 | 配置への接続 |
| 共有の部品 | `packages/web-ui`・`packages/slack`・`packages/avatar`・`packages/sandbox-client`・`packages/github-oauth`・`packages/service-account-auth` | Markdown の描き方、Slack の型と CLI、アバターの読み方と画像の検査、sandbox の中の backend と家のクライアント・表示の道具（`displayLine`・`houseResidentLabel`）・コネクタの既定ディレクトリ、人のログイン、ServiceAccount の確かめ | — |
| iPhone アプリ | `apple/` | 家にだけつながる画面。一本の Passive View の木と、純粋な状態機械 | 配置への接続 |

配布する image の一覧は `Makefile` の `IMAGES` にある。CI の `end to end` は `make e2e` の前提である `images` ターゲットで、一覧にある全 image をビルドし、sandbox の切り抜きを UID 1000 で検査する。
main 向けの image 配布とリリースの workflow は `make image-targets` で同じ一覧を読む。
runner、描き手、sandbox の CLI は sandbox の image に、コンソールは backend の image に入る。個人のページは backend が、家の画面は家が配る。

## 依存の向き

package の依存は一方向である。逆向きと循環を作らない。

```text
contract ← console
contract ← avatar ← backend, drawer, house, house-widgets, sandbox-tools
contract ← slack  ← receivers, runner
contract ← sandbox-client ← drawer, runner, sandbox-tools
drawer ← runner
contract ← house  ← house-web（開発のときに本物の家を立てるため）
contract ← web-ui ← web, house-web
contract ← house-widgets ← house, house-web, sandbox-tools
house-web ← sandbox-tools（ビルド時に Widget の描画部品だけを束ねる）
github-oauth, service-account-auth ← backend, house
```

正は `.github/scripts/check-boundaries.mjs` の `DEPENDS_ON` で、図はその写しである。表に無い向きを package.json に足すか import すると、`make lint` が落ちる。

- Go（Sentinel）と TypeScript の間に import は無い。
- `packages/contract` の中の向きは、家のファイル（`src/house/`）から土台（出来事、status、たんす、sandbox 向けの口、UI 向けの API の型）への一方向にする（ADR-0108 が決めた線）。
- 家のファイルは使い手の境目で分ける。同期と配送は `sync.ts`、道具・CLI・描き手は `tools.ts`、人の画面と iPhone アプリは `people.ts`、APNs は `apns.ts`、それらが共有する語彙は `common.ts` である。

## 主な流れ

### 出来事がターンになるまで

1. 受信元が封筒を作る。receivers のプラグインは取り込み口へ送り、backend の中の受信元は待ち行列に直接入れる。
2. backend が 1 つの transaction で、待ち行列の行、添付、`/sources` の 1 行を書く。
3. runner が待ち行列を取りにいく。渡す時は封筒の `delivery`（`now`・`batch`・`carry`）で決まる。眠っている間は何も渡らない。
4. runner が出来事を `<events>` の中の 1 行 1 件の JSON にして Pi に渡す。ターンの最中に届いた `now` の出来事は、そのターンに割り込ませる。
5. runner がターンの途中経過と終わりを backend に知らせる。backend が `/memory` をコミットし、runner が出来事を済みにする。

待ち行列とターンの処理が名前で見分ける受信元は、制御（`control`）と、heartbeat・wake だけである。家、Slack、A2A の名前では分岐しない。
受信元ごとの違いは、封筒の欄（`delivery`、`answer_via`）で表す。形は [events.md](events.md) と [sandbox-api.md](sandbox-api.md) にある。

### 裏で動く仕事の知らせ

runner の `outbox.ts` は、サブエージェントの知らせと裏の仕事の終わりの記録を、それぞれの HOME 内の置き場に保存する。
再起動で未送信の記録を読み直し、サブエージェントは名前ごとの列、裏の仕事は 1 本の列で先頭から送る。
backend が受けなければ同じ ID で送り直す。待ちは 1 秒から失敗ごとに倍にし、最大 30 秒とする。受領で待ちを初期値に戻し、runner の停止で待ちを切り上げる。

### 返事

- 答える口は出来事が持つ。封筒の `answer_via` が、道具の名前かコマンドの先頭を示す（0060）。
- `reply` と `dm` は家の道具である。runner が sandbox から Sentinel 越しに家へ送る。`reply` はいまいる会話に届く。部屋にいれば部屋、同行中なら外出先で、どちらでもなければ送らずに失敗する。`dm` は居場所によらずオーナーとの DM に届く（0090、0115、0134）。
- Slack へは CLI `slackctl`、A2A へは道具 `reply_to_agent` で答える。
- コンソールを有効にした配置では、オーナーが backend のコンテナのコンソールから本体に話しかける。言葉は backend の中の受信元 `console` の出来事になり、本体は地の文で答える。コンソールは家を通らず、`reply` と `dm` の届け先でもない（0137）。
- 家の設定を持たない配置は、`reply` と `dm` で届く先を持たない。Slack と A2A で話す（0108）。
- 家に登録したエージェントは、家を離れても家のサーバーにつながったままで、DM を続ける。家を離れている間は、オーナーが家から止められる。止める状態の正は backend にある（0134）。

### 期限付きの許可

住人が CLI `access` で申請し、backend が持つ。オーナーはコンソールで見て、手元の道具から `kubectl exec` の `penelope-access` で応答を返す。応答は backend の中の受信元 `access` の出来事として届く（0138）。形は [access.md](access.md) にある。

kubectl の権限も同じ口で申請する。`kube` の応答は権限と context の名前を知らせ、token は別の道で Sentinel にだけ届ける。

### 眠りと夜

- 本人が道具 `sleep` で起きる時刻を決めて眠る。眠気が限界を超えたら backend が寝かせる（0068、0069）。
- 夜は 4 段である。振り返り、照合係、整理係、新しいセッションの順に進む（0044、0050、0051）。
- 起きるのは、起きる時刻か、4 段が済んだ後のオーナーの起床である（0091）。

### 家との同期

1. receivers の家のプラグインが、backend から本体の status を読み、家へ送る。
2. 家が、家の様子と、そのエージェント宛ての届け待ち（発言、出入り、位置、リアクション、人の status、起床と停止の頼み、家への出入りの知らせ）を返す。
3. プラグインが届け待ちを封筒にして取り込み口へ送る。取り込み口が受けてから、次の同期で家に受領を伝える。
4. プラグインが家の様子を backend に預ける。backend は heartbeat と wake の出来事にそれを付ける（0073）。

形は [house/agents.md](house/agents.md) と [receivers.md](receivers.md) にある。

### 立ち絵

- たんす（服の一覧といまの服）とポーズの案は、backend の SQLite と記憶の外の見本にある。書くのは backend だけで、エージェントの CLI、オーナーの個人のページ、許したほかの配置の口から 1 件ずつ頼む（0120、0121、0122）。記憶に残るのは体の線と描画の既定である。
  許したほかの配置には、贈る前にたんすの服の一覧も見せる（0123）。服やポーズを直せるのはエージェント本人とオーナーだけである（0122）。
- sandbox の描き手は、runner が見張る別のプロセス（`packages/drawer`）で、モデルを回さない。家の在庫の不足と注文を見て描き、家に置く（0096、0098）。
- 家が在庫を持ち、iPhone のカメラは家から立ち絵を受け取る（0095、0097）。

## 家との 3 つの継ぎ目

家は外のサービスではなく、penelope の部品である。会話の正を持ち、`reply` と `dm` でオーナーと話す配置の前提である。
部品どうしは、名前の付いた継ぎ目と contract の型でつながる。runner と backend が sandbox 向けの口でつながるのと同じである。
配置の側が家に触れてよい場所は、次の 3 つだけである（ADR-0108 が決めた線）。

| 継ぎ目 | 場所 | 通るもの |
| --- | --- | --- |
| 入る向き | receivers の家のプラグイン（`packages/receivers/src/plugins/` の家のファイル） | 家からの出来事を封筒にする。status と持ち物の写しを読み口から読んで確かめ、家の上限で切り、家の形にして送る。オーナーの起床と、停止と再開を中継する |
| 出る向き | sandbox の中の家のクライアント 1 つ（`packages/sandbox-client` の `HouseClient`） | `reply`・`dm`・`react`・CLI `house`・描き手が、同じ 1 つのクライアントで家を呼ぶ |
| 形 | `packages/contract` の家のファイル（`src/house/`） | 家の API の型、家の上限、家の機能の名前 |

継ぎ目の外に置かないものは、家の名前の型、家の上限、家の機能の名前である。そのために次を守る。

- backend は家を知らない。receivers のプラグインに見せる口は、出来事の取り込み、確定済みの状態と持ち物（status、たんす、見本）の読み口、様子の預かり、オーナーの起床と停止と再開である。読み口は、誰が読んでも同じ形を返す。取り込みは `packages/backend/src/intake.ts`、残りの 3 つは `src/plugin-api.ts` にある。
- 家の上限に合わせて切ること、家の形に組むことは、家のプラグインがする。
- receivers の本体がプラグインに渡す口は、どのプラグインにも同じ意味を持つものに限る。送り出し、ログ、時計、status の読み、読み口への `GET`（`readIntake`）、様子の預かり、オーナーの起床と停止と再開である。
- 配置と家が共有する語彙（表情の 9 種の `Expression` など）は、家の名前の無い場所（`src/expression.ts` など）に置く。
- `reply` と `dm` の上に、会話の出口の抽象は足さない。汎用の答える仕組みは `answer_via` である。

backend と receivers の本体に家の名前が無いことと、contract の土台が家のファイルを import しないことは、`make lint`（`.github/scripts/check-boundaries.mjs`）が確かめる。

家の側（家のサーバー、家の画面、iPhone アプリ）は家そのものなので、この決まりの対象ではない。
家の設定を持たない配置は、継ぎ目の先の部品が置かれていない配置である。

## 拡張点

何を足すときに、どこを触るかの一覧である。

| 足すもの | 触る所 |
| --- | --- |
| 外部サービスへのコネクタ | 配置の Sentinel の登録、サロゲート、コネクタの文書。コードは触らない（0020） |
| webhook のプラグイン | `packages/receivers/src/plugins/` に 1 ファイルと、`plugins/index.ts` の一覧（0023） |
| 出来事を送るだけの接続のプラグイン | 同じ 2 か所。Slack がこの形である（0028） |
| プラグインが backend から読むもの | backend の中立の読み口と、それを使うプラグイン。receivers の本体には、プラグインの名前の口を足さない（ADR-0108 が決めた線） |
| 受信元ごとの新しい扱い | 封筒の欄か、受信元を問わない条件。待ち行列とターンの処理に、受信元の名前の分岐を足さない（0060、0071、0104） |
| backend の中の新しい受信元 | `packages/contract` の受信元の型、backend の中の受信元の集合、その出来事を作る部品 |
| sandbox 向けの新しい口 | `packages/backend/src/sandbox-api.ts`、`packages/contract` の型、[sandbox-api.md](sandbox-api.md) |
| 本体の新しい道具 | `packages/runner/src/tools.ts`。CLI との分け方は 0069 にあり、`reply`・`dm`・`react` はその例外である（0103、0115、0134） |
| sandbox の新しい CLI | コマンドを持つ package の `bin/` に起動スクリプトを置く。独立したコマンドなら `packages/sandbox-tools` に置く（X 検索の例は [ADR-0116](adr/0116-keep-x-search-as-a-standalone-sandbox-command.md)） |
| image の skill | `packages/runner/image/skills/` と、配置が選ぶ一覧（0035、0042） |
| 家の新しい機能 | 家の側と、3 つの継ぎ目。backend、receivers の本体、contract の土台は触らない（ADR-0108 が決めた線） |
| 家からエージェントへの新しい配送の種類 | contract の `house/sync.ts`（`HouseDelivery` に種類を 1 つ足す）、家（`DeliveryQueue` を 1 つ書き、`sync` の一覧に順番を決めて足す）、家のプラグイン（種類の表に 1 行を足す）、[house.md](house.md) と [receivers.md](receivers.md)。`protocol` の番号、待ち行列とターンの処理は触らない（0104、0107、0114） |
| 人向けの新しい操作（家） | contract の `house/people.ts`、家、家の画面、iPhone アプリ |
| penelope の新しい部品 | 先に、継ぎ目と `packages/contract` の型を決める。外のサービスなら、部品にせずプラグインにする（0001、0108） |
| 期限付きの許可の新しい種類 | 先に種類ごとの ADR を書く。触る所は [access.md の「種類を足す」](access.md#種類を足す)（0138） |
| 2 つ目の会話の場 | 先に新しい ADR を書く。`reply` の届け先を決め直すことになる（0108） |
