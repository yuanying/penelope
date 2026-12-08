# たんすと立ち絵の仕様

オーナーは家の iPhone アプリで立ち絵を重ねて撮り、家の Web で住人の在庫を見て注文や破棄を行えます。ここでは記憶の中のたんすとポーズの案、sandbox の CLI `wardrobe`、在るべき在庫と注文、描き手を定めます。

方針は [ADR-0092](adr/0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)（たんすといまの服）、[ADR-0093](adr/0093-add-a-face-to-the-mood.md)（気分の顔）、[ADR-0094](adr/0094-grow-poses-in-one-list-written-by-the-backend.md)（ポーズの案と書き手）、[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md)（在庫）、[ADR-0096](adr/0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)（描き手）、[ADR-0097](adr/0097-serve-the-camera-from-the-house.md)（カメラ）にあります。[ADR-0098](adr/0098-draw-one-time-stock-orders-after-replenishment.md) は一回限りの注文、[ADR-0099](adr/0099-send-a-wardrobe-catalog-separately-from-status.md) はたんすの一覧の別送、[ADR-0100](adr/0100-show-stock-to-the-owner-in-the-house.md) はオーナー向けの在庫を定めます。

口の形はそれぞれの仕様書にあります。

| 誰と誰の間 | 仕様書 |
| --- | --- |
| CLI・描き手と backend | [sandbox 向けの口の「たんすとポーズの案」「描き手」](sandbox-api.md#たんすとポーズの案) |
| 個人のページと backend | [UI 向けの API の「ポーズ」](ui-api.md#ポーズ) |
| 描き手と家 | [家の「立ち絵の在庫」](house/agents.md#立ち絵の在庫) |
| アプリ・家の Web と家 | [家の「カメラ」](house/people.md#カメラ)、[「オーナー向けの立ち絵の在庫」](house/people.md#オーナー向けの立ち絵の在庫)、[「着替えの出来事」](house/people.md#着替えの出来事) |

型は `packages/contract` の `src/wardrobe.ts` と、各仕様書が指すファイルが正です。

## 言葉

| 言葉 | 意味 |
| --- | --- |
| たんす | エージェントが持つ服の一覧 |
| いまの服 | たんすの中で、いま着ている 1 着 |
| 気分の顔 | `mood` に添える、表情の 9 種の 1 つ |
| ポーズの案 | 立ち絵を描くときのポーズの一覧 |
| 見本 | 服またはポーズごとに 1 枚の固定の絵。写真には使わない |
| 立ち絵 | 写真に重ねる透過の絵。1 枚が全身・膝から上・バストアップの画像を持つ |
| 在庫 | 家が持つ、まだ消えていない立ち絵 |
| 描き手 | sandbox の中で立ち絵を描くプロセス |

## 記憶の中のファイル

どれも `/memory/avatar/` にあります。CLI と個人のページからの変更を書くのは backend だけです（[ADR-0094](adr/0094-grow-poses-in-one-list-written-by-the-backend.md) の Decision 項 3）。エージェントは CLI で、オーナーは個人のページで、1 件ずつの操作を頼みます。

| ファイル | 中身 |
| --- | --- |
| `wardrobe.yaml` | たんすと、いまの服の印 |
| `wardrobe/<服の ID>.webp` | 服の見本 |
| `poses.yaml` | ポーズの案 |
| `poses/<ポーズの ID>.webp` | ポーズの見本 |
| `appearance.yaml` | 体の線、LoRA、`keep`、場面の例。服は持たない |

- ID は英小文字か数字で始まる、英小文字・数字・`-` の 40 文字以下です（`WARDROBE_ID`）。見本のファイル名にそのまま使います。
- 名前は空白だけではない 40 Unicode コードポイント以下、タグ（`prompt`）は 1,000 文字以下の 1 行です。服は 50 着まで、ポーズは 50 個まで、指名できるポーズは 8 個までです。
- 見本は WebP で、長辺 768 px 以下、512 KiB 以下です。見本は透過でなくても使えます。撮影・試し描き用の構図画像には透過が必要です。見本の場所は ID から決まり、ファイルに書く欄はありません。見本が無い項目は、描き手が描くまで見本なしで出ます。
- backend は操作のたびにファイル全体を書き直します。知らない欄は残します。コメントは残りません。

### `wardrobe.yaml`

```yaml
wearing: suit
outfits:
  - id: suit
    name: 黒のパンツスーツ
    prompt: "black business suit, collared white shirt, black trousers, black pumps,"
  - id: knit
    name: 白いニットと茶のスカート
    prompt: "white knit sweater, brown long skirt, brown boots,"
```

- `wearing` は `outfits` にある ID です。服が 1 着も無いたんすでは `null` です。
- `prompt` は、体の線（`appearance.yaml` の `body`）の直後に置く服のタグです。色まで書きます。色を書かないと、絵ごとに色が変わります。
- 型は `WardrobeFile` です。

### `poses.yaml`

```yaml
poses:
  - id: wave
    name: 手を振る
    prompt: "standing, facing viewer, looking at viewer, waving, one hand raised,"
    by: self
  - id: peace
    name: ピースサイン
    prompt: "standing, facing viewer, looking at viewer, peace sign, v, hand beside face,"
    moods: [happy, laughing]
    named: true
    by: owner
  - id: run-away
    name: 走り去る後ろ姿
    prompt: "from behind, back view, facing away, running away, arms swinging, one foot off the ground,"
    faceless: true
    full_only: true
    named: true
    shape: square
    by: owner
```

| 欄 | 省いたとき | 中身 |
| --- | --- | --- |
| `id`・`name`・`prompt` | 省けない | ID、名前、ポーズのタグ（カメラの位置、体の向き、顔の向き、手足） |
| `moods` | どの気分でも使う | 合う気分の顔の空でない一覧。重複は初出だけを残す。`faceless` とは一緒に書けない |
| `faceless` | `false` | 顔が見えないポーズ。表情のタグを付けずに描き、どの気分のときも出せる |
| `full_only` | `false` | 全身だけ。膝から上とバストアップを作らない |
| `named` | `false` | 指名できる。カメラのポーズの一覧から呼べる。おまかせには出ない |
| `shape` | `portrait` | 画像の形。`portrait`（縦長）か `square`（正方形） |
| `by` | `self` | 足した人。`self`（エージェント）か `owner` |

型は `PosesFile` と `Pose` です。

### 読めない項目

- backend は、ファイルが YAML として読めないか、一番上の形が違うとき、操作を `409`（`wardrobe-unreadable`）で断ります。エージェントが手で直すか、履歴から戻します。
- 項目の 1 つが形に合わないとき（ID の形、欠けた欄、空の `moods`、知らない表情、`faceless` と `moods` の両方）、その項目だけを無いものとして扱います。backend は status と一覧に出さず、描き手は描きません。ほかの項目は使えます。
- `wardrobe check` は、同じ規則でファイルを読み、使えない項目と理由を出します。

### 最初の 1 回の移し方

backend は起動のとき、`/memory/avatar/appearance.yaml` があれば、足りないファイルを 1 回だけ作ります（[backend.md の「たんすへの移し方」](backend.md#たんすへの移し方)）。在るファイルには触りません。

- `wardrobe.yaml` が無ければ、`appearance.yaml` の `outfit` と `outfitName` から、ID `outfit-1` の服を作り、`wearing` にします。`outfitName` が長ければ最初の 40 コードポイントを使います。`outfitName` が無いか、切り詰めても名前として使えなければ、名前は `outfit-1` です。`outfit` が無ければ、服の無いたんすを作ります。`appearance.yaml` からは `outfit` と `outfitName` の欄だけを外し、ほかの行は変えません。
- `outfit-1` を作った場合は、`PENELOPE_AVATAR` で選んだアバターの基本の服を、その後ろに並べます。`outfit-1` と ID またはタグが同じ服は足さず、合わせて 50 着までです。写し元のたんすが無いか読めなければ、`outfit-1` だけで移します。
- `poses.yaml` が無ければ、基本のポーズ（リポジトリの `assets/avatars/poses.yaml`）を写します。
- 書いたファイルだけをコミットします。

リポジトリの基本のアバター（`assets/avatars/<名前>/`）は `wardrobe.yaml` を持ち、`appearance.yaml` に `outfit` を持ちません。自分のポーズを持たせたいアバターは `poses.yaml` も持てます。

## CLI `wardrobe`

`wardrobe` は sandbox の image に入ります。backend の [たんすとポーズの案の口](sandbox-api.md#たんすとポーズの案)を呼びます。ファイルは書きません。使い方は image の skill `wardrobe` にあります。

| CLI | 中身 |
| --- | --- |
| `wardrobe` または `wardrobe list` | たんすの服（ID、名前、タグ、見本の有無）と、いまの服の印 |
| `wardrobe wear <服の ID>` | 着替える |
| `wardrobe add --name <名前> --prompt <タグ> [--id <ID>] [--wear]` | 服を足す。`--wear` でそのまま着る |
| `wardrobe remove <服の ID>` | 服を消す。いまの服は消せない |
| `wardrobe pose list` | ポーズの案（ID、名前、タグ、印、足した人） |
| `wardrobe pose add --name <名前> --prompt <タグ> [--id <ID>] [--moods <顔>,<顔>… \| --faceless] [--full-only] [--named] [--shape portrait\|square]` | ポーズを足す |
| `wardrobe pose remove <ポーズの ID>` | ポーズを消す |
| `wardrobe check` | ファイルを読み、使えない項目と理由を出す |

- `--id` を省くと、backend が `outfit-<n>` または `pose-<n>`（使っていない最小の `n`）を付けます。
- 成功したら、変わった項目を 1 行で出します。例: `Wearing knit (白いニットと茶のスカート).`
- 引数が誤っているときは、通信せずに終了コード 2 で終わり、正しい形を 1 行で出します。backend が断ったとき（同じ ID がある、いまの服を消そうとした、上限）と通信に失敗したときは、理由を出して終了コード 1 で終わります。
- CLI に試し描きはありません。エージェントは `sdctl` で自分で描いて確かめます。

image の skill `self-portrait` は、服のタグを `wardrobe list` のいまの服から読みます。

## 在るべき在庫

描き手は、いまの服について、次の枚数の「まだ使っていない立ち絵」を家に持つことを目指します（[ADR-0095](adr/0095-keep-single-use-standing-pictures-in-the-house.md) の Decision 項 2）。

| 枠 | 既定の枚数 | 数える絵 |
| --- | --- | --- |
| 今の気分のおまかせ | 4 | いまの服、`slot: "pool"`、顔が今の気分の顔か、顔の無い絵 |
| ほかの気分のおまかせ | 顔ごとに 1 | いまの服、`slot: "pool"`、その顔 |
| 指名できるポーズ | ポーズごとに 1 | いまの服、`slot: "named"`、そのポーズ、顔が今の気分の顔（顔が見えないポーズは顔なし） |

- おまかせの枠は、指名の印の無いポーズから描きます。その顔に合うポーズ（`moods` に顔がある、`moods` が無い、または `faceless`）から、枠にまだ無いポーズを先に選びます。顔が見えないポーズは、今の気分の枠にだけ使います。
- 指名できるポーズの枠は、今の気分に合うポーズにだけ作ります。
- 合うポーズが 1 つも無い枠は描きません。
- 使った絵は補充の枚数に数えません。指名の補充では、同じ服・顔・ポーズ・構図組の使用済みを `replaces` に指定できます。おまかせの使用済みと、着替え後の旧服の使用済みは、[家が在庫の規則](house/agents.md#使った絵の回収)に従って回収します。描き手を必要としません。
- 旧服の未使用は、たんすの有効な描画入力に合う限り、上限に達しても保ちます。描画入力が変わった絵、服やポーズの削除で不要になった絵、オーナーが明示的に捨てた絵は家が退役させます。
- 既定の在庫上限は 1 人 512 MiB です。構図セットの画像だけを数えます。5 人なら上限の合計は 2.5 GiB で、SQLite・見本・一時ファイルは別です。下調べの素材の透過 PNG は 3 構図で約 1.9 MB、同じ素材を品質 90 の WebP にした例は約 0.2 MB でした。上限や新しい素材の容量を推定した値ではありません。

### 注文

[ADR-0098](adr/0098-draw-one-time-stock-orders-after-replenishment.md) の注文は、指定の服・顔・ポーズの絵を一度だけ追加するもので、自動補充の目標は変えません。いま着ていない服も注文できます。注文の絵も、描いたポーズの `named` に従って `pool` か `named` に入ります。受理した絵は通常の在庫と同じように数えます。撮影、破棄、回収で絵が無くなっても注文は増えません。いまの服で目標を下回った場合だけ自動で補充します。

- 注文で明示したポーズには、いまの気分の顔ではなく指定した顔を使います。顔が見えないポーズには表情のタグを付けません。
- ポーズを省いたときは、指定した顔に合う、顔の見える非指名ポーズから描き手が選びます。服と顔の組に対して未使用の絵が少ないポーズを先にします。
- 描く前に注文の残数と服・顔・ポーズの組を照合します。服やポーズの削除などで描けなくなった注文と、再試行待ちの注文は飛ばし、描ける次の注文に進みます。

## 描画入力の照合

`StandingSource` の指紋は小文字 16 進 64 文字の SHA-256 です。比較する実装が揃うように、次の値を UTF-8 の JSON 配列にし、余白を足さずにハッシュします。

| 欄 | 配列の要素 |
| --- | --- |
| `figure` | 確定済み `appearance.yaml` と `sdctl-params.yaml` のそれぞれのファイルバイト列の SHA-256（無ければ `null`） |
| `outfit` | 服の `prompt` |
| `pose` | ポーズの `prompt`、`moods`（重複を除き文字順に並べた配列、無ければ `null`）、`faceless`、`full_only`、`shape`（既定を補ってから並べる） |

`face` は実際に描いた表情の語（顔なしは `null`）です。名前・見本が変わっただけで絵は退役させません。家へ渡す status の `avatar_revision` は、その読み取り元の `avatar/` ツリー ID です。同じ同期に載る `WardrobeView.source` は `figure` と、確定済みのすべての服・ポーズの ID をキーにした `outfits`・`poses` です。ポーズの値は `digest` と照合に使う `named`、`full_only`、`moods` または `faceless` を持ちます。

描き手は [`DrawerWork.avatar_revision`](sandbox-api.md#描き手) が指す確定済みツリーから材料と指紋を取り、描画後と送信の再試行前に照合し直します。自動補充では、服を着替えた、用途や描く顔がその枠から外れた、素材が変わった場合は描画結果を送らず、最新の状態から数え直します。注文用では、残数、注文の指定と描画入力を照合し、注文が消えたか使った入力が合わなくなったら結果を捨てます。着替えや気分の変化だけでは、注文の絵を捨てません。家は [receivers の `sync`](receivers.md#家のプラグイン) で受けた一覧と絵を照合します。新しい入力の絵が同期より先に届いたときは、家の在庫 `rev` の変化を待ち、長期ポーリングの期限が来ても状態を読み直します。ローカルの入力が変わらず、自動補充がまだ必要か、絵に合う注文の残数があるときだけ、同じ ID・本文で再送します。古い絵を受理して同期の遅れを埋めません。試し描きは依頼時の服・ポーズの案・`source.face` で描きます。

## 描き手

描き手は sandbox のコンテナの中で、runner が本体のセッションとは別のプロセスとして動かします（[pod.md の「描き手」](pod.md#描き手)）。コードは `packages/drawer` にあります。モデルを回さず、出来事を入れません。

### 待つものと、比べ方

描き手は 2 つの口で変化を待ちます。どちらかが変わるたびに、在るべき在庫と家の在庫を比べ直します。

| 待つ口 | 分かること |
| --- | --- |
| backend の [`GET /v1/drawer/work`](sandbox-api.md#描き手) | 気分の顔、たんすとポーズの案が変わったこと、試し描きの頼み |
| 家の [`GET /v1/agent/stock`](house/agents.md#立ち絵の在庫) | 在庫、撮った・捨てたこと、カメラが開いているか、待っている指名のポーズ、描き直しの頼み、注文と容量不足による停止 |

たんす・ポーズの案・体の線・描画の既定は、`/memory/avatar/` の確定済みの同じ版から読みます。描き手は、どの絵を描いている途中かを永続に持ちません。落ちたら、立ち上がり直して同じ比べをします。描きかけの絵は捨てます。

描き手は家の在庫 GET で `orders` と `stock_full` を含む `HouseStock` を受け取ってから、家向けの描画・在庫送信・進捗送信を始めます。在庫を読めなければ家向けの描画と書き込みを行わず、GET を試し直します。`404` の場合は 60 秒後に再試行します。個人のページの試し描きは backend だけで完結します。

描き手は起動・再接続直後に在庫を確認すると、[`PUT /v1/agent/stock/progress`](house/agents.md#立ち絵の在庫) に `HouseStockProgress` を送ります。それ以降は、プロセスが動いている間、`idle`・`unavailable` でも 20 秒以内の間隔で送ります。長期ポーリングや描画先の復旧を待つ間も止めません。

### 描く順

1. 試し描き。
2. カメラが開いていて、今の気分のおまかせに出せる絵（使った絵を含む）が 1 枚も無いときの、最初の 1 枚。
3. カメラが開いていて、オーナーが待っている指名のポーズ。
4. 見本の無い、いまの服の見本。
5. 今の気分のおまかせの残り。
6. 見本の無いポーズの見本。
7. 指名できるポーズ。
8. ほかの気分のおまかせ。
9. オーナーの注文。描ける注文を受付順に 1 枚ずつ描きます。
10. いま着ていない服のうち、見本の無い服の見本。

1 枚描くたびに順を見直します。自動補充と注文の描画は、容量不足で家が止めた間は行いません。試し描きと見本は在庫の容量に数えないので続けられます。

### 1 枚の描き方

以下は初版の値です。実際の描画先での画質と負荷は試験配置で確かめます。

1. タグを組みます。`appearance.yaml` の `body` をそのまま、描く服の `prompt`、ポーズの `prompt`、描く顔のタグ（`faceless` なら付けない）、`full body, solo, simple background, grey background` の順です。
2. sd-webui の `POST /sdapi/v1/txt2img` を呼びます。描画の既定は確定済み `avatar/` ツリーの `sdctl-params.yaml` です。`sampler` は API の `sampler_name` に移し、`override_settings` や `alwayson_scripts` は要求に写します。大きさは `portrait` が 896×1152、`square` が 1024×1024 です。1 回に 1 枚だけ描き、描き直しでは種を変えます。
3. sandbox に同梱した `isnet-anime` の重みを使い、ローカルの ONNX 実行環境で背景を切り抜きます。マスクを作る処理は描画と別にし、切り抜きのために共有 sd-webui を呼びません。
4. マスクを確かめます。アルファ 128 以上を前景とします。最上行の前景が 100 画素を超える絵（頭が切れている）、左右の端の列の前景が 50 画素を超える絵（手が切れている）を弾きます。長辺を 256 px 以下に縮めたマスクで、全体の 1% 以上を占める塊が 2 つ以上ある絵も弾きます。靴底が下端に接するだけの絵は通します。
5. 通った絵を `POST /sdapi/v1/img2img` で 1.5 倍にし、切り抜きと確かめをもう一度行います。
6. `full_only` でなければ、膝から上（頭の頂から人物の高さの 64% まで）とバストアップ（36% まで）を切り出します。上に人物の高さの 5% の余白を付け、幅は上げた手が入るまで広げます。それぞれ `img2img` で高さ 1152 にし、切り抜きと確かめを行います。
7. 透過の WebP を家へ届けます。品質 90、アルファは無損失を最初の値にし、透過の縁と顔を PNG の実物と比べて確かめます。

気分の顔のタグの最初の値は次のとおりです。

| 顔 | タグ |
| --- | --- |
| `neutral` | `light smile` |
| `happy` | `smile, happy` |
| `laughing` | `laughing, open mouth, closed eyes` |
| `surprised` | `surprised, open mouth, wide-eyed` |
| `thinking` | `thinking, hand on own chin, looking away` |
| `worried` | `worried, furrowed brow` |
| `sad` | `sad, frown` |
| `sleepy` | `sleepy, half-closed eyes` |
| `angry` | `angry, pout` |

見本は、服なら見本の対象の服を使い、顔が `neutral` で `standing, facing viewer, arms at sides` のポーズ、ポーズならいまの服と今の気分の顔で、手順 4 までを行い、長辺 768 px の WebP にして [backend に渡します](sandbox-api.md#たんすとポーズの案)。在庫には入れません。

### 描けなかったとき

- 確かめを通らなかった絵は、種を変えて描き直します。1 枚につき `PENELOPE_STOCK_ATTEMPTS` 回まで試し、通らなければその枠を `failed` として家に知らせ、次の枠へ進みます。
- 自動補充の枠や注文が `failed` なら、対象の描画入力が変わったとき、オーナーが描き直しを頼んだとき（家の `retries` が増えたとき）、30 分たったときに、もう一度試します。注文の失敗は注文 ID ごとに扱います。
- 描画やローカルの切り抜きが利用不能なら、新規生成を止め、状態を `unavailable` にして家に知らせます。描画先に接続できない、`502`・`504`、120 秒で応答が無いなど一時的な失敗は、30 秒から倍にして最大 10 分まで待って再確認します。ONNX の実行環境や重みを読み込めないときは、使えると確認するまで新規生成はしません。既存在庫は撮影に使えます。
- 家に届かないときは、描けた絵を手元に 1 枚だけ持ち、2 秒から倍にして最大 30 秒まで待って届け直します。その間は次を描きません。
- 家が `409`（`stale-order`）で断った注文の絵は、すぐ捨てて在庫と注文を読み直します。再送せず、描画の `failed` にも数えません。
- 家が `507`（`stock-full`）で断ったら、未使用の絵を消さずに自動補充と注文を止め、家は停止理由をカメラと在庫パネルに出します。注文の失敗には数えません。在庫の回収やオーナーの破棄で余裕ができたら比べ直します。

### 共有の sd-webui の使い方

- 共有先で自動補充を有効にする条件は、全配置を通じて裏の処理を同時に 1 要求までにし、オーナーが待つカメラ・試し描きや対話的な利用を、次の補充より先に処理できることです。共有先への描画と拡大がこの制御の対象です。切り抜きは sandbox の中で行います。実行中の要求の割り込みはしません。
- 描き手は `sdctl` を介さず、`SDCTL_URL` の API を呼びます。描画と拡大の各要求に `override_settings_restore_afterwards: true` を付けます。`GET /sdapi/v1/progress` は観測用で、予約でも排他でもありません。後から `/options` で戻す方式は、他の利用者の変更を上書きできるため採りません。
- 試験配置では、描画先がモデル設定を実際に復元することも確かめます。復元・直列化・優先を保証できない共有先では自動補充を有効にしません。制御できる描画先、または他の利用との競合を管理できる明示的な試験配置から始めます。

### 試験配置で確かめること

- ローカル ONNX のマスクを確認し、1 ID が揃うまでの時間、最初の 1 ID、対話との競合を分けて測ります。runner と切り抜きの同時稼働時は sandbox 全体のピークメモリと上限までの余裕を実測し、安全に収まらなければ有効化しません。下調べの切り抜き単体の RSS は、同時稼働時の余裕を示す値ではありません。共有描画の負荷も確認してから広げます。
- 過去の 10.6〜10.7 秒は txt2img の中央値で、hires ×1.5 の約 11.2 秒やローカル切り抜きの約 1 秒（ピーク RSS 約 1.8 GB）を含みません。36 構図中 28 合格は全身 12 枚の個別構図の数で、3 構図が揃った 1 ID の合格率ではありません。旧 14 枚の試算を、今の 12 枚と指名の合計に当てません。
- 後ろ走りの 0/6 から 5/6 は同じ seed の比較で、基準の機械検査は欠陥を 7/19 見逃しました。別の seed と服で靴底の接触、床の影、顔の向き、服の透けを確認します。靴底と拡大の値は上の手順を出発点とし、試験配置の実物で確かめます。

### 設定

runner の環境変数です。

| 変数 | 既定 | 中身 |
| --- | --- | --- |
| `PENELOPE_DRAWER` | `off` | 条件を満たす試験配置などで明示的に `on` にする |
| `PENELOPE_STOCK_CURRENT_MOOD` | `4` | 今の気分のおまかせの枚数 |
| `PENELOPE_STOCK_OTHER_MOODS` | `1` | ほかの気分の顔ごとの枚数。`0` でほかの気分を描かない |
| `PENELOPE_STOCK_NAMED` | `1` | 指名できるポーズごとの枚数 |
| `PENELOPE_STOCK_ATTEMPTS` | `3` | 1 枚を描く試行の上限。初回を含む |

既定の枚数では、指名できるポーズが 5 個のとき、いまの服の在庫は 4 + 8 + 5 = 17 枚です。

## 流れのまとめ

| きっかけ | 起きること |
| --- | --- |
| エージェントが `wardrobe wear` | backend が `wardrobe.yaml` を書いてコミットする。status のいまの服が変わる。家が変更 ID と時刻を受け、そのときの会話を確認できれば着替えの 1 行を記録する。描き手が新しい服の在庫を描き始める |
| エージェントが `mood` で顔を変える | status の気分の顔が変わる。家はカメラに出す絵を新しい顔のものに替える。描き手は新しい顔を今の気分の枚数まで描く |
| オーナーが撮る | アプリが写した絵を家に知らせる。家が「使った」印を付ける。描き手が不足を補い、家が回収の規則に従って使った絵を消す |
| オーナーが捨てる | 家がその絵をすぐ消し、数を残す。描き手はいまの服で目標を下回った枠だけを補充する |
| オーナーが注文する | 家が残数を持つ。描き手が自動補充の後で描き、家が新しい絵を受理した分だけ残数を減らす |
| ポーズを足す・消す | backend が `poses.yaml` を書いてコミットする。描き手が見本と、指名できるポーズなら 1 枚を描く。消したポーズの絵は確定済みの一覧を受けた家が退役させる |
| オーナーが試し描きを頼む | backend が頼みを持ち、描き手が先に描いて backend に返す。在庫には入らない |
