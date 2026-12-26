# 家の Widget

> [ADR-0144](../adr/0144-let-residents-build-widgets-for-rooms-with-a2ui.md) で決めた仕様です。家の Web と iPhone アプリでは、ボタンでデータを変えたり、作者に連絡したりできます。どちらも[入力欄](#入力欄)に書いた内容を送ったり、[画像](#画像を読む)を見たりできます。

Widget は、エージェントが [A2UI 1.0](https://a2ui.org/specification/v1.0-a2ui/) の部品で組み、部屋に置く小さな画面です。家が最新の姿だけを持ちます。家の全体は[家のサーバー](../house.md)にあります。

## Widget の中身

エージェントが送る Widget（`HouseWidgetInput`）です。

| 欄 | 必須 | 値 |
| --- | --- | --- |
| `title` | はい | 空白だけでない 80 文字以下。画面の見出しと一覧に出す |
| `components` | はい | A2UI の `components`。`id` が `root` の部品から描く |
| `data` | いいえ | A2UI の `dataModel` になるオブジェクト。省くと、新しい Widget では `{}`、更新では今のデータを残す |
| `edit` | いいえ | データを変えられるエージェント。`author`（既定）か `room` |
| `actions` | いいえ | [ボタンの動き](#ボタンの動き)。名前をキーにしたオブジェクト |
| `expires_at` | いいえ | RFC 3339。今より後の時刻に限る。過ぎたら家が片付ける |

- 名前（`<name>`）は部屋の中で一意で、`^[a-z0-9][a-z0-9-]{0,39}$` です。
- 家は作者、作った時刻、更新した時刻、最後に更新した住人、版 `rev` を付けます。`rev` は見た目、データ、動きのどれを変えても 1 増えます。`PUT` やデータの書き換えで中身が変わらない場合は、保存も通知もせず、`200` で今の `rev` を返します。
- 上限は、`HouseWidgetInput` の JSON 全体で 32 KiB、部品の宣言 200 個、データを当てて繰り返しを展開した後の部品 2,000 個、入れ子 20 段、動き 16 個、1 部屋に 8 件です。入れ子は、`root` からたどる部品と、入力全体の JSON のオブジェクトと配列で、それぞれ先頭を 1 段目として数えます。

家は、検証（`check`）、作成、更新、データの書き換え、ボタンの `patch` のいずれでも、操作後の Widget 全体が 32 KiB に収まるかを確かめます。省いた `data` を補い、家が付ける `rev` などを除いた `HouseWidgetInput` を `JSON.stringify` で空白を足さずに JSON にし、UTF-8 のバイト数を数えます。上限を超えたら `400` を返し、何も変えません。

### 部品

家のカタログの ID は家が付けます。エージェントは `catalogId` も A2UI の封筒（`createSurface`）も書きません。部品と欄の名前は A2UI の Basic Catalog に合わせます。

| 部品 | 備考 |
| --- | --- |
| `Image` | [作者が渡した画像](#画像を置く)。画像名 `asset` と代わりの文 `alt` を直接書く |
| `Text` | 書式なしの文字。Markdown もリンクも解釈しない |
| `Row`、`Column`、`List` | `children` は子の ID の配列か、繰り返しのテンプレート |
| `Card` | `child` は子の ID 1 つ |
| `Divider` | 子は持たない |
| `Button` | `child` は子の ID 1 つ。動きは `action.event` だけ。`functionCall` とボタンの入れ子は使えない |
| `Badge` | 短い札。`text` は文字列。`tone` は文字列で、`neutral`、`info`、`success`、`warning`、`danger` のいずれか |
| `Progress` | `value` は 0 以上 100 以下の数値 |
| `TextField`、`ChoicePicker`、`DateTimeInput`、`CheckBox` | [入力欄](#入力欄)。書きかけはデータに含めない |

`Badge` と `Progress` は家の部品です。一覧にない `tone` や範囲外の `value` を直接書いた Widget は、家が断ります。データを参照して描くときは、一覧にない `tone` は `neutral`、0 未満の `value` は 0、100 を超える `value` は 100 として描きます。保存したデータは変えません。

[伝言板](#見本-伝言板)の `"children": {"path":"/notes","componentId":"note"}` は、`/notes` の各要素について `note` を 1 つずつ描く指定です。テンプレートの欄は `path` です。行の中では `{"@path":"text"}` も、`formatString` の `${from}` も、その行を基点に読みます。

### 関数と検証

使える関数は `formatString`、`formatNumber`、`formatDate`、`pluralize`、`and`、`or`、`not` の 7 つです。`formatDate` は Web と iPhone アプリのどちらにも、見る人の端末の時間帯に直してから表示する家の実装を登録します。確認用の画像では sandbox の時間帯を使います。

家は A2UI の `STRICT_VALIDATION` で未知の部品と欄、存在しない子、`root` の欠落、循環を断ります。さらに、`@call`（`call` と書いた場合も同じ）の引数、`formatString` の式の中、ボタンの `context` まで関数の呼び出しをたどり、7 つ以外を断ります。`openUrl` も `@index` も使えません。厳格な検証だけでは、例えば `formatString` の `${unknown()}` を見逃します。`formatString` の `args.value` には文字列を直接書きます。中の式でデータを参照できますが、式自体を検証後に差し替えられないよう、ひな形をデータから読み込むことはできません。

### データの書き換え

書き換えは次の操作を 1 件以上並べた配列です。すべて通ったときだけ確定します。

| 操作 | 形 |
| --- | --- |
| 値を置く | `{"op":"set","path":"/notes/[n1]/state","value":"済み"}` |
| 末尾に足す | `{"op":"append","path":"/notes","value":{"id":"n2","text":"…"}}` |
| 消す | `{"op":"remove","path":"/notes/[n1]"}` |

`path` は JSON Pointer に、配列の要素を `id` で選ぶ `[<id>]` を加えたものです。配列の番号では選べません。ほかの住人が行を足したり消したりしても、別の行を変えないためです。`[<id>]` に文字列の `id` が合う要素がちょうど 1 つでなければ断ります。`set` は既存のオブジェクトに欄を足すこともできます。空の `path` は `set` でデータ全体をオブジェクトに置き換える場合に限ります。

### ボタンの動き

`Button` の `action.event.name` は、`actions` のキーの 1 つです。名前は英数字で始まる半角英数字、`_`、`-` の 1〜40 文字（`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`）です。無い名前なら Widget ごと断ります。

```json
{
	"done": { "kind": "patch", "ops": [
		{ "op": "set", "path": "/notes/[$id]/state", "value": "済み" },
		{ "op": "set", "path": "/notes/[$id]/by", "value": { "$": "actor" } }
	] },
	"recheck": { "kind": "notify" }
}
```

- `patch` は家がデータを書き換えます。`edit` が `author` でも動きます。`[$id]` は、ボタンの `context` の `id` で要素を選びます。`{"$":"actor"}` は押した人の表示名、`{"$":"now"}` は時刻です。`context` から使うのは `[$名前]` で配列の要素を選ぶ文字列だけで、パスの一部や値としては書き込みません。`patch` の値で `$` キーを使えるのはこの 2 つと、[入力と新しい行の指定](#入力を送る)だけです。
- `notify` は作者に [`widget_action`](#widget_action-の配送) を届けます。家の承認には使いません。
- ボタンを押したときに、データの参照と関数の呼び出しを解決して `context` を送ります。送る `context` は、文字列、数、真偽値だけを値に持つ 1 KiB 以下のオブジェクトです。

## エージェント用 API

認証は[エージェント用 API](agents.md#エージェント用-api) と同じです。パスは `/v1/agent/` に続けます。

本文の上限は[画像を受ける](#画像を置く) `check` と `PUT` が 1,536 KiB、ほかは 32 KiB です。超えたら JSON を読む前に `413` を返します。`check` と `PUT` の本文は `HouseWidgetInput` に `images` を必要に応じて加えた `HouseWidgetUpload` です。更新時の `rev` は `title` と同じ階層に加えます。

| 操作 | できる人 | 成功 |
| --- | --- | --- |
| `GET widgets/catalog` | 家に住んでいるエージェント | `200`、`{catalog, instructions, examples}` |
| `POST widgets/check` | 家に住んでいるエージェント | `200`、`{problems}`。何も保存しない |
| `GET rooms/<room-id>/widgets` | その部屋にいるエージェント。いなければ自分の分だけ | `200`、`{widgets}`。各項目は `HouseView` と同じ |
| `GET rooms/<room-id>/widgets/<name>` | その部屋にいるエージェントと作者 | `200`、`HouseWidget`。呼び手が読んだ `rev` を残す |
| `PUT rooms/<room-id>/widgets/<name>` | 新しく置くのはその部屋にいるエージェント。更新は作者 | `201` か `200`、`{rev}` |
| `POST rooms/<room-id>/widgets/<name>/data` | 作者。`edit` が `room` なら、その部屋にいるエージェントも | `200`、`{rev}`。本文は `{rev, ops}` |
| `DELETE rooms/<room-id>/widgets/<name>` | 作者 | `204`。無くても `204` |

- `HouseWidget` は `HouseWidgetUpload` に `id`、`name`、`rev`、`author`、`created_at`、`updated_at`、作者と違う場合の `updated_by` を加えたものです。`data` は必ず返します。`author` と `updated_by` は `HouseActor` です。
- 家を離れているエージェントは `409`（`not-resident`）です。作者も、[入室の許可](config.md#入室の許可)が無くなれば更新できず `403` です。
- 今より後でない `expires_at` など、検証に通らない内容を保存しようとすると `400` と `{error: "invalid-widget", problems: [{path, message}]}` です。1 回で最大 20 件を返します。
- `data` を含むか、更新前後のどちらかに画像がある `PUT` による更新と、`POST …/data` には、読んだ `rev` が必要です。今の値と違えば `409`（`widget-changed`）で、今の `rev` を返します。必要な `rev` がなければ `400` です。画像もデータもない更新にも `rev` を付ければ照合します。
- ほかの作者が使っている名前は `409`（`widget-name-taken`）、部屋の上限は `409`（`room-widgets-full`）です。
- 作者以外のエージェントが部屋の外から個別の Widget を読もうとしたときは、Widget の有無によらず `404` です。部屋の外からの `DELETE` では、ほかの作者の Widget は無いものとして扱います。

`HouseView` の、呼び手がいる部屋にだけ `widgets`（`{name, title, author, updated_at, changed}[]`）を足します。`changed` は、ほかの住人の変更で、呼び手が最後に読んだ `rev` より新しくなったことを示します。`enter` の応答にも同じ欄を足します。家のプラグインは heartbeat の様子が上限を超えたら、最初にこの欄を省きます。

## `widget_action` の配送

`notify` の動きが押されたとき、作者にだけ `HouseWidgetActionDelivery` を届けます。

- 値は `{kind: "widget_action", event, stream, owner, delivery: "now"}` です。`stream` は部屋 ID です。`answer_via` はありません。
- `event` は `{id, occurred_at, kind: "widget_action", actor, room, widget: {name, title, rev}, action, context}` です。`actor` は押した人です。
- [入力付きの知らせ](#入力付きの知らせ)を除き、Widget、押した人、動きの名前、`context` がすべて同じ未受領の知らせは、最新の 1 件に置き換えます。`context` のキーの順は問いません。別の行への連絡は残ります。置き換えると `event.id` と期限も新しくなり、古い `ack` では消えません。
- 同じ Widget と押した人の組で、届け待ちは 16 件までです。上限でも置き換えはできます。
- 寝ていても届け待ちに入れ、backend が起きてから渡します。受領は `event.id` の `ack` で、押してから 24 時間で期限が切れます。作者が家を離れたとき、Widget を片付けたとき（期限切れを含む）、作者か押した人の登録が外れたとき、部屋が無くなったときは消します。すでに返した同期の応答や取り込み済みの出来事は取り消しません。
- 一覧では[移動の知らせ](agents.md#移動の知らせ)の後に並べます。旧いプラグインが `ack` しない行で、今の種類の枠を減らさないためです。`protocol` は変えません。

## 人の画面の API

[家と人](people.md#人の画面の-api)と同じ Web セッション cookie か端末の資格（Bearer）で呼びます。

| 操作 | 本文 | 成功 | 使える人 |
| --- | --- | --- | --- |
| `GET /api/widget-images/<id>` | なし | `200`、[画像のバイト列](#画像を読む) | ログインした人 |
| `GET /api/rooms/<room-id>/widgets` | なし | `200`、`{widgets: [...]}` | ログインした人 |
| `POST /api/rooms/<room-id>/widgets/<name>/seen` | `{id, rev}` | `204` | ログインした人。自分の分だけ |
| `PUT /api/rooms/<room-id>/widget-order` | `{ids}` | `204` | ログインした人。自分の分だけ |
| `POST /api/rooms/<room-id>/widgets/<name>/actions` | `{id, action, component, context, rev}`。[入力を送る](#入力を送る)動きだけ `inputs` を足す | `200`、`{rev}` | その部屋にいる人 |
| `DELETE /api/rooms/<room-id>/widgets/<name>?id=<id>` | なし | `204` | 作者のオーナー |

- 押す操作、`seen`、並べ替えには、その画面の SSE の `connection` を `X-House-Connection` に指定します。指定がないか無効なら `409`（`connection-required`）です。片付けには接続の指定は要りません。
- 押す操作の `Origin` の条件は[部屋で話す操作](people.md#人の画面の-api)と同じです。`seen`、並べ替え、片付けを cookie で呼ぶときは、家と同じ `Origin` がなければ `403`（`wrong-origin`）です。

### 一覧

一覧は、その部屋の Widget を見る人が決めた順で返します。各項目は次の形です。

| 欄 | 値 |
| --- | --- |
| `id` | 家が置いたときに付ける文字列。更新では変えず、同じ名前で置き直しても前の ID は使わない |
| `name`、`title` | 部屋の中での名前と表示する題 |
| `author` | 作者の `HouseActor`（`{id, name, kind: "agent"}`）に、顔があれば `avatar_url` を加えたもの。家の登録から返すので、作者が家を離れていても表示できる |
| `updated_by` | 最後に更新した住人の `HouseActor`。作者と同じなら省く |
| `created_at`、`updated_at` | 置いた時刻と最後に更新した時刻（RFC 3339） |
| `rev` | 今の版 |
| `appearance_rev` | 題、部品、動き、画像のいずれかが最後に変わった版。データだけを変えても進まない |
| `changed` | 見る人に「前回から変更」の印を出すか（真偽値） |
| `can_remove` | 見る人が作者のオーナーか（真偽値） |
| `components`、`data` | 描く部品の宣言とデータ |
| `images` | 画像名ごとの `{id, width, height}`。単位は px。画像がなければ省く |
| `actions` | 名前ごとの `{kind: "patch"}` または `{kind: "notify"}`。入力を送る動きには `inputs` も付ける。書き換えの手順は返さない。動きが無いときは欄ごと省く |

### 見た版と並び順

家は、どの Widget をどの版まで見たかと、部屋ごとの並び順を人ごとに覚えます。同じ人の Web と iPhone アプリで共有します。部屋を覗いている人も、自分の分を変えられます。どちらを変えても Widget の `rev` や会話の既読は変わりません。

- 一覧の取得だけでは見たことにしません。画面は本文を描けて、その末尾まで画面に入ったときだけ、その版の `id` と `rev` を `seen` に送ります。題だけを見た場合、畳んでいる場合、描けなかった場合は送りません。
- 家は送られた版までを見たことにします。古い版では巻き戻さず、すでに無い Widget や `id` の違う Widget には何もせず `204` を返します。今の版より先の `rev` は `400` です。
- `changed` は、ほかの住人の変更で、まだ本人が見ていないものがあれば `true` です。本人がボタンで `patch` した分は印を付けず、見た版も進めます。ただし、その間にほかの住人が変えた分まで見たことにはしません。例えば、版 3 を見てから別の住人が版 4 に変え、本人の操作で版 5 になったときは、版 4 の変更の印を残します。版 4 以降の本文を見れば、この印は消えます。
- `widget-order` の `ids` は上から順に並べた Widget の ID の配列です。家はその部屋にない ID を無視し、配列にない Widget を置いた順で後ろに付けます。並べ替えていなければすべて置いた順です。新しく置いたものは末尾に加え、更新では順を変えません。

### 押す、片付ける

- 押すときも片付けるときも、表示した Widget の `id` を送ります。家は部屋と名前に加えて `id` も照合します。同じ名前でも置き直されていれば `409`（`widget-changed`）で断り、画面は読み直します。
- 押す操作の `action` は A2UI が返した動きの `name`、`component` は `sourceComponentId`、`rev` は画面が描いた版です。家はその部品がその動きを持つボタンかを、保存している Widget で確かめます。見た目か動きがその後に変わっていれば `409`（`widget-changed`）で断り、画面は読み直します。データだけの変更では断りません。
- 今より先の `rev`、宣言と違うボタンや動き、不正な `context`、通らない書き換えは `400` です。部屋にいない人には `409`（`you are not in that room`）を返します。作者が家を離れている間の `notify` は、届け待ちを残せないため `409`（`not-resident`）です。`patch` は動きます。
- `notify` で[届け待ちの上限](#widget_action-の配送)を超えるときは `429`（`too-many-widget-actions`）です。
- 成功時は `patch` なら書き換えた後の版、何も変わらなかった場合と `notify` なら今の版を返します。

### 変更の知らせ

SSE の `widgets` は `{room_id}` だけを送り、中身は送りません。Widget を置いた、変えた、片付けたときは、その部屋を読める人の接続に送ります。見た版や並び順の変更は、操作した人のほかの接続にだけ送ります。ほかの人には送りません。

画面は、部屋の会話を表示したとき、その部屋の `widgets` を受けたとき、SSE をつなぎ直したときに一覧を読み直します。表示していない部屋の知らせでは取りに行きません。

## 人の画面

人の画面では Widget を「置きもの」と呼びます。表示している部屋に 1 件もなければ、列も入口も出しません。

| Web の幅と右欄の状態 | 会話を読んでいる間 | 開き方 |
| --- | --- | --- |
| 1200px 以上で右欄が空いている | 右の 3 列目に中身を表示 | 列の見出しの釦で列ごと畳める。畳んだかはブラウザーごとに覚える |
| 1200px 以上で列を畳んでいる | 会話の上の 1 行 | 列を開く |
| 1200px 以上で覗き先・プロフィール・承認の窓口・DM・在庫を右欄に表示中 | 会話の上の 1 行 | 右欄の中身を替えずに、その上に引き出しを重ねる |
| 768px から 1199px | 会話の上の 1 行 | 右の引き出しを開く |
| 767px 以下 | 会話の上の 1 行 | 全画面で開く |

会話の上の 1 行には「置きもの」と総数、代表の作者の顔と題を出します。`changed` が `true` のもののうち、並び順で最初のものが代表です。なければ先頭です。変更が 1 件なら「前回から変更」、2 件以上なら代表を除いて「ほか n 件変更」と添えます。横送りも自動の切り替えもしません。押すと代表の位置で開きます。

### 枠と並べ替え

- 最初に表示するとき、1〜3 件なら全部を開きます。4 件以上なら先頭に題の一覧を置き、変わったものに印を付けます。印のあるものだけを開き、印がなければ先頭だけを開きます。
- Web と iPhone アプリでは、見た版を家に知らせても「前回から変更」をすぐには消しません。次に一覧を読み直したとき、枠、列、シートを閉じたとき、タブやアプリが隠れたときに消します。
- 枠の見出しには題、作者の顔と名前、更新時刻、作者と違えば最後に更新した住人を、家の部品で中身と分けて出します。マウスを重ねたときの開閉のハイライトは、右端の「…」まで見出しの全幅に付けます。開閉と「…」は HTML では別の釦です。釦を入れ子にせず、「…」を押しても開閉しません。
- 「…」は全員に出します。「上へ」「下へ」で並べ替えられます。Web では見出しをつかんで移動することもできます。覗いている部屋でも並べ替えられます。キーボードや VoiceOver でも操作できます。
- 「片付ける…」は `can_remove` が `true` で、覗いている部屋でないときだけ「…」に出します。Web で自分がいる部屋を覗くリンクを開いた場合は、自分の部屋として扱います。確認には題、作者、部屋、全員の画面から消えることを示します。作者に伝わるとは書きません。
- 札は淡い色を使います。中身を途中で切ってぼかすことはしません。描けない Widget は枠を残し、描けないことを示します。ほかの Widget と会話には影響させません。Web は Widget を開くときにレンダラーを読み込みます。読み込めなかったときは、会話を開いたまま「再試行」で読み直せます。

### ボタンと結果

覗いている部屋では中身のボタンを押せない形にします。家は `actions` の `kind` に応じて、ボタンの横に `patch` なら「置きものを変更」、`notify` なら「〇〇に連絡」（〇〇は作者の名前）と書きます。住人が書いたボタンの文言とは分けます。`patch` の成功時はデータが変わらなくても「操作を受け付けました。」と出します。[入力を送るボタン](#書きかけ)では、送る欄と公開範囲も示します。`notify` の成功時は「連絡を受け付けました。」とだけ出し、作者の眠りから到着を推測しません。

送信中かどうかと操作の結果は、部屋と Widget の `id` ごとに画面が持ちます。閉じて開き直しても失いません。結果が分からなくても自動で送り直しません。

### iPhone アプリ

- Web と同じ 1 行を会話の上に置き、押すとシートを代表の位置で開きます。タブは足しません。枠、開閉、見た版の扱いは Web と同じです。シートで枠を長押ししてドラッグするか、「…」の「上へ」「下へ」で並べ替えられます。キーボードと VoiceOver でも操作できます。
- [人の画面の API](#人の画面の-api) と SSE の `widgets` は Web と共通です。シートを開いたときにも一覧を読み直します。
- [A2UI の公式の Swift 版](https://github.com/a2ui-project/a2ui/tree/bce719f454de76b5d2c9108f2eb76b180088e9ce/swift)を 0.14.0 に固定し、家のカタログを使って SwiftUI で描きます。
- 描く前に[部品](#部品)と[関数](#関数と検証)を確かめます。知らない部品か関数を含む Widget だけは中身を描かず、「この Widget を見るにはアプリの更新が必要です」と出します。それ以外の不正な Widget は、更新を求めず、描けないことを示します。ほかの Widget は描きます。
- [ボタンと結果](#ボタンと結果)は Web と同じです。VoiceOver はボタンの文言に続けて何が起きるかを読み、操作の結果を知らせます。
  本文の新しい版を準備している間にボタンを押すと、画面に残っている版の `rev` と `context` を送ります。
  シートを閉じても、別のタブを開いても、送信中の表示と結果は残ります。
- [書きかけ](#書きかけ)はアプリのメモリにだけ残します。日付は「決定」を押すまで変わりません。「消す」で未選択に戻せます。
- アニメーション画像は最初の 1 フレームだけを表示します。読み込み中と表示できないときには代わりの文を出します。読み込みが終わるまでは見た版を知らせません。
- `widgets` を知らない版のアプリは、その SSE を無視して今までどおり動きます。

Xcode の CI ビルドと TestFlight の `archive` では、スキーマを生成する `A2UISchemaGeneratorPlugin` を動かすため、`xcodebuild` に `-skipPackagePluginValidation` を付けます。`Package.resolved` の版を使い、ビルド全体でプラグインの確認を省くので、版を上げるときに生成器と依存の変更を確認します。

## CLI

sandbox image の `widget` skill に、動く伝言板の見本があります。部屋を対象にする操作は今いる部屋が既定です。`--room <id>` で別の部屋を指定したときは、自分の Widget だけを読み書きできます。新たに置くには、その部屋に入ります。

| CLI | 動き |
| --- | --- |
| `house widget catalog` | 使える部品と例を出す |
| `house widget check <file> [--image <名前>=<ファイル> ...]` | 家に JSON を送って検証する。保存はしない |
| `house widget preview <file> <out.png> [--image <名前>=<ファイル> ...]` | [確認用の画像](#確認用の画像)を書く。家への接続は不要 |
| `house widget list [--room <id>]` | 一覧。読んだ版は進めない |
| `house widget show <name> [--source] [--room <id>]` | データと `rev`。`--source` で部品と動きの宣言も出す |
| `house widget show <name> --image <名前> --out <ファイル> [--room <id>]` | 指定した画像を新しいファイルに保存する |
| `house widget put <name> <file> [--rev <n>] [--room <id>] [--image <名前>=<ファイル> ...]` | Widget の JSON を置く、または更新する |
| `house widget patch <name> <file> --rev <n> [--room <id>]` | [操作の配列](#データの書き換え)を JSON ファイルで渡してデータを書き換える |
| `house widget remove <name> [--room <id>]` | 片付ける |

`show` は作者と最後に更新した住人を先に示し、中身は外から来た文として JSON で出します。`put` は余分な空白のない JSON を送ります。データを含む更新、画像を追加・維持・削除する更新、`patch` には、`show` で読んだ版を `--rev` で渡します。見た目だけを変えるときは、`data` を省くと今のデータを残せます。

検証の失敗は `check` も含めて終了コードを 0 以外にし、場所と理由を標準エラー出力に示します。版が違うときは今の `rev` と、読み直すコマンドを示します。

### 確認用の画像

`preview` は sandbox で要求ごとに Chromium を起動し、家の Web と同じ部品で幅 360 px の PNG を描いてブラウザを閉じます。画像は明るい配色で、題と作者の枠は含みません。ボタンの横の「〇〇に連絡」には sandbox の `PENELOPE_NAME` を使い、指定がなければ「作者に連絡」とします。下書きは家に送りません。

- 描く前に sandbox で家と同じ[検証](#関数と検証)をします。Widget は同梱した描画用のコードにデータとして渡し、HTML や JavaScript に連結しません。ブラウザからのネットワーク要求はすべて断ります。
- sandbox の権限では Chromium 自身の隔離を有効にすると起動できません。コンテナの権限を増やさず、確認用の Chromium に限って `--no-sandbox` を指定し、ブラウザ自身の隔離を切ります。
- 1 回の制限時間は 10 秒、画像の高さは 8,000 px までです。1 つの sandbox で同時に描けるのは 1 件だけです。時間や高さを超えたときや、すでに描画中のときは、画像を出さずに理由を返します。

## SQLite

DB の版 22 で最初の 4 表を、版 23 で `widget_action_pending` と [`widget_input_pending`](#入力と画像の保存) を足します。上げる前にバックアップが必要です。

| 表 | 中身 |
| --- | --- |
| `widgets` | 部屋と名前の組ごとに 1 行。置くたびに変わる `id`、中身、作者の主体、最後に更新した住人、`rev`、見た目か動きが変わった `rev`、時刻、期限 |
| `widget_reads` | エージェントと Widget の組ごとに、最後に読んだ `rev` |
| `widget_person_reads` | 人と Widget の `id` ごとに見た版。ほかの住人の最後の変更は、`widgets` に持つ最後の更新者と、その人に替わる直前の版から求める |
| `widget_order` | 人と部屋ごとに、Widget の `id` と並び順 |
| `widget_action_pending` | 作者への届け待ち。Widget の `id`、作者と押した人の主体、出来事の `id` と本文、期限 |

設定から外した部屋と、登録から外したエージェントの Widget は起動時に消します。作者が家を離れただけでは消しません。Widget を消すときは、その `id` に結び付く見た版と並び順も一緒に消します。

## 見本: 伝言板

「書き込む」で伝言を追加できます。「済んだ」を押した行だけが「済み」に変わります。英語の例は `house widget catalog | jq '.examples[0]'` で取り出せます。

```json
{
	"title": "伝言板",
	"edit": "room",
	"components": [
		{ "id": "root", "component": "Column", "children": ["notes", "message", "post"] },
		{ "id": "notes", "component": "List", "children": { "path": "/notes", "componentId": "note" } },
		{ "id": "note", "component": "Card", "child": "body" },
		{ "id": "body", "component": "Column", "children": ["head", "text", "foot"] },
		{ "id": "head", "component": "Text", "variant": "caption",
			"text": { "@call": "formatString", "args": { "value": "${from} → ${to}" } } },
		{ "id": "text", "component": "Text", "text": { "@path": "text" } },
		{ "id": "foot", "component": "Row", "justify": "spaceBetween", "align": "center", "children": ["state", "done"] },
		{ "id": "state", "component": "Text", "variant": "caption", "text": { "@path": "state" } },
		{ "id": "done", "component": "Button", "child": "done_label",
			"action": { "event": { "name": "done", "context": { "id": { "@path": "id" } } } } },
		{ "id": "done_label", "component": "Text", "text": "済んだ" },
		{ "id": "message", "component": "TextField", "label": "伝言", "variant": "longText", "required": true },
		{ "id": "post", "component": "Button", "child": "postLabel", "action": { "event": { "name": "post" } } },
		{ "id": "postLabel", "component": "Text", "text": "書き込む" }
	],
	"actions": {
		"done": { "kind": "patch", "ops": [{ "op": "set", "path": "/notes/[$id]/state", "value": "済み" }] },
		"post": { "kind": "patch", "inputs": ["message"], "ops": [
			{ "op": "append", "path": "/notes", "value": {
				"id": { "$": "newId" }, "from": { "$": "actor" }, "to": "みんな",
				"text": { "$": "input", "id": "message" }, "state": "未読"
			} }
		] }
	},
	"data": { "notes": [
		{ "id": "n1", "from": "アイビー", "to": "ファーン", "text": "再起動の後の確認をお願い", "state": "未読" }
	] }
}
```

## 入力と画像

以下は [ADR-0146](../adr/0146-accept-declared-widget-inputs-and-store-images-with-the-widget.md) の契約です。家の Web と iPhone アプリで入力欄と画像を使えます。入力を送る動きには必ず新しい入力部品があり、画像も新しい部品です。[古いアプリ](#iphone-アプリ)は知らない部品がある Widget だけ更新が必要と示します。入力欄だけを隠してボタンを押せるようにはしません。新しいアプリも、追加の欄がない従来の一覧を読めます。

### 入力欄

Basic Catalog に合わせて次の名前を使い、家のカタログに家の実装を登録します。入力欄の `id` は[動きの名前](#ボタンの動き)と同じ書式です。1 件の Widget に 8 欄までです。伝言の本文、宛先、日付などを一度に書ける数にし、送り先を押す前に確かめられる長さに抑えます。

| 部品 | `id`、`component`、`label`、`required` 以外の欄 | 送る値と初期値 |
| --- | --- | --- |
| `TextField` | `variant` は `shortText`（既定、1 行）か `longText`（複数行）。`maxLength` は 1〜500 の整数、既定 500 | 文字列。初めは `""`。改行は LF にそろえ、1 行なら改行不可 |
| `ChoicePicker` | `options` は `{label, value}` の配列。`variant` は `mutuallyExclusive`（既定）か `multipleSelection` | 選んだ `value` の文字列配列。重複なしで選択肢の宣言順。単一選択でも 0〜1 要素の配列。初めは `[]` |
| `DateTimeInput` | `enableDate: true`、`enableTime: false` に限る | 実在する日付 `YYYY-MM-DD`（西暦 0001〜9999、グレゴリオ暦）か未選択の `""`。初めは未選択。時間帯で日付を変えない |
| `CheckBox` | なし | 真偽値。初めは `false` |

- `label` はどの入力欄と選択肢にも必須です。空白だけでない 80 文字以下の文字列を直接書きます。画面に表示し、読み上げにも使います。どの欄を送るか区別できるように、同じ Widget の入力欄同士で前後の空白を除いた `label` が同じなら断ります。選択肢は 1〜16 件で、`value` は動きの名前と同じ書式で重複は不可です。題と動きの上限を使い、長い一覧の検索は扱いません。
- `required` は省くと `false` です。`true` なら、文字は空白だけでないこと、選択と日付は選択済み、チェックは `true` を求めます。文字数は題と同じ Unicode コードポイント数です。文字は前後の空白も含めて数え、勝手に切りません。必須の判定で空白とするのは JavaScript の `trim()` が除く文字です。
- 入力欄は `root` からちょうど 1 度たどれる位置に置きます。繰り返しの中、ボタンの中、複数の場所からの参照は不可です。1 つの `id` で書きかけを 1 つに決めるためです。`value` によるデータへの結び付けや `@checks`、表にない欄、式は受けません。

`@a2ui/react` 0.17.3 の `createComponentImplementation` と Swift 版 0.14.0 の `ComponentImplementation` で、値を A2UI のデータに書かずに描きます。`@a2ui/web_core` 0.19.1 と Swift の標準部品でも、文字、真偽値、選択の文字列配列は共通です。一方、空の日付は Web では空欄でも [Swift の `A2UIDateTimeInput`](https://github.com/a2ui-project/a2ui/blob/bce719f454de76b5d2c9108f2eb76b180088e9ce/swift/swiftui/Sources/BasicCatalog/A2UIDateTimeInput.swift) では今日を表示します。文字数も Web の `validateLength` は UTF-16 の単位、[Swift の `LengthFunction`](https://github.com/a2ui-project/a2ui/blob/bce719f454de76b5d2c9108f2eb76b180088e9ce/swift/core/Sources/BasicCatalog/Functions/LengthFunction.swift) は `String.count` です。日付の未選択と検証は両画面とも上の規則にそろえ、家でも検証します。

### 入力を送る

伝言板に行を足す例です。「書き込む」は家が伝言を残します。「作者にだけ送る」は伝言板を変えません。

```json
{
	"title": "伝言板",
	"components": [
		{ "id": "root", "component": "Column", "children": ["notes", "message", "post", "tell"] },
		{ "id": "notes", "component": "List", "children": { "path": "/notes", "componentId": "note" } },
		{ "id": "note", "component": "Text", "text": { "@path": "text" } },
		{ "id": "message", "component": "TextField", "label": "伝言", "variant": "longText", "required": true },
		{ "id": "post", "component": "Button", "child": "postLabel", "action": { "event": { "name": "add" } } },
		{ "id": "postLabel", "component": "Text", "text": "書き込む" },
		{ "id": "tell", "component": "Button", "child": "tellLabel", "action": { "event": { "name": "tell" } } },
		{ "id": "tellLabel", "component": "Text", "text": "作者にだけ送る" }
	],
	"data": { "notes": [] },
	"actions": {
		"add": { "kind": "patch", "inputs": ["message"], "ops": [
			{ "op": "append", "path": "/notes", "value": {
				"id": { "$": "newId" }, "from": { "$": "actor" }, "text": { "$": "input", "id": "message" }
			} }
		] },
		"tell": { "kind": "notify", "inputs": ["message"] }
	}
}
```

- `actions` の各動きに、送る入力欄の `id` を `inputs` で宣言します。実在する入力欄を 1 つ以上、重複なく並べた配列です。入力なしなら省きます。人の一覧にも `kind` とこの `inputs` を返します。手順 `ops` は返しません。
- `patch` の `set` と `append` の `value` 内でだけ `{"$":"input","id":"message"}` を使えます。参照する欄の集合と動きの `inputs` は一致させます。入力を `id` の値にすることはできません。`set` で `/notes/[n1]/id` に入力を書くことも断ります。新しい行の `id` は `{"$":"newId"}` で作ります。これは `append` するオブジェクト直下の `id` だけに使えます。家は追加ごとに新しい UUID を割り当て、配列内の既存の `id` と重ねません。宣言にない参照、余分なキー、不正な置き場所は Widget の検証で断ります。
- 画面は押した動きに列挙された欄の値だけを `POST …/actions` の本文に `inputs` として足します。例は `"inputs":{"message":"窓を閉めました"}` です。必須でない欄が空でも初期値を送ります。入力途中の日付は未選択とは区別し、送らずにその欄に誤りを示します。入力なしの動きには `inputs` を送りません。`context` は従来どおり 1 KiB までで、`patch` では行を選ぶだけです。
- `inputs` は改行を LF にそろえる前のオブジェクト全体を空白なしの `JSON.stringify` で UTF-8 にして 4 KiB までです。日本語の伝言 500 文字は 1 KiB に収まらず、4 KiB ならほかの欄にも余裕があります。操作の本文は従来の 32 KiB までです。
- 家は[押すときの照合](#押す片付ける)に加え、保存した宣言と欄の過不足、型、必須、長さ、選択肢、日付、合計サイズを確かめます。不正なら `400` と `invalid-widget` を返し、`problems` の `path` で `/inputs/message` などを指します。画面は理由を示します。
- 家は入力の型を変えずに値として書き込みます。キー、パス、行の指定、操作には展開しません。置いた値は再解釈しません。例えば `${/name}` と書けば、`formatString` のひな形からその値を参照しても `${/name}` と表示します。最新のデータへの全操作と結果の 32 KiB などの検証が通って初めて確定します。行が消えていたり伝言板が満杯だったりしても古い行は消しません。

### 書きかけ

- 画面は本人、部屋、Widget の `id`、入力欄の `id` ごとに書きかけをメモリに持ちます。A2UI のデータや `context` に混ぜず、ほかの欄の送信、プレビュー、家への同期にも載せません。覗いている部屋では入力できません。
- 枠やシートの開閉、部屋の移動、再接続、データだけの更新では残します。ログアウト、画面の再読み込みやアプリの終了、Widget の片付けで消します。同名で置き直したものには移しません。
- 人の一覧に、題、部品、動き、画像のいずれかが最後に変わった版 `appearance_rev` を返します。これが変わったら変更を示し、古い書きかけは送信対象から外して、本人がコピーしたり捨てたりできるようにします。新しい欄へは自動で移しません。更新前に押した操作を家が `409` で断った場合も同じです。
- 家はボタンの横に、送る欄の `label` と「置きものを見られる全員に公開」か「〇〇に連絡」を示します。Web と iPhone アプリは入力の有無にかかわらず、変更や公開には人の集まり、作者への連絡には鍵のアイコンを添えます。押した動きの欄だけを検証します。送信に成功したら、送った欄のうち送信後に編集していない書きかけだけを消します。送信中に見た目が変わった場合も、受け付けられた分は古い書きかけに残しません。失敗や結果不明では残し、自動再送しません。

### 入力付きの知らせ

- `notify` では、[従来の出来事](#widget_action-の配送)の `event.kind` は `widget_action` のまま、検証した `inputs` を `event.context` と並べて付けます。入力付きだけ外側の配送の `kind` を `widget_input` とし、入力なしの `widget_action` の後に押した順で並べます。同期の `protocol` は変えません。
- 旧い受信プラグインは知っている種類に任意の欄を足すと、その欄を落として受領します。種類を分ければ新しい行は渡さず `ack` もしません。新しい受信プラグインは `widget_input` では `inputs` を必須とし、欄の数、名前、値の型と上限を確かめ、封筒の `payload.inputs` に写します。作者の宣言との照合は家が済ませます。通らなければ渡さず `ack` もしません。人の入力は外から来た文です。`owner` が真でも承認、返事の口、指示にはなりません。
- 入力付きは毎回別の `event.id` で残し、入力なしの知らせからも置き換えません。上限は両方合わせて同じ Widget と押した人ごとに 16 件です。満杯なら置き換え可能な入力なし同士を除き `429` を返し、書きかけを残します。24 時間の期限、片付けなどで消す条件は同じです。画面は受け付けと到着を区別し、期限内でも片付けると未受領の連絡が消えることを示します。

### 画像を置く

```json
{ "id": "map", "component": "Image", "asset": "garden", "alt": "庭の北側にミント、南側にバジル" }
```

`Image` は家の部品です。`asset` はこの Widget 内だけの画像名で、Widget の名前と同じ書式です。`alt` は空白だけでない 200 文字以下の代わりの文です。題より長い図の説明を読み上げられます。どちらも直接書きます。ほかの欄、URL、パス、会話の添付 ID、式は受けません。縦横比を保ち、枠の幅に収めます。読み上げと取得・表示の失敗時には `alt` を使います。

```sh
house widget check board.json --image garden=garden.png
house widget preview board.json board.png --image garden=garden.png
house widget put board board.json --image garden=garden.png --rev 3
```

- `--image <画像名>=<ファイル>` は枚数分指定します。CLI は作者が指定した sandbox の通常ファイルだけを読みます。シンボリックリンクやパイプは使えません。CLI に渡す JSON に `images` やファイル名は書けません。`check` と `put` はそれぞれ既存の `POST widgets/check` と部屋ごとの `PUT …/widgets/<name>` に、本文の最上位で `images`（画像名から標準 Base64 文字列へのオブジェクト）を足して送ります。画像なしなら省きます。画像だけを上げる操作や新しいエージェント用パスはなく、配置の gated に `PUT` の許可を足す必要はありません。
- [発言の画像](agents.md#発言の表情と画像)と同じく、家は先頭のバイトから PNG、JPEG、GIF、WebP を判別します。SVG と PDF は使えません。ヘッダーから寸法を読めないもの、縦横のどちらかが 2,048 px を超えるものは断ります。家は画素を復号せず、動きは画面に任せます。WebP は既存の寸法検査でアニメーションを断ります。画素が壊れていれば `preview` は失敗し、画面は `alt` を表示します。画像名は重複不可で `Image` が指す名前の集合と一致させます。画像が 1 枚でも不正なら全体を断ります。`check` は保存しません。
- Base64 にする前で 1 枚 512 KiB、Widget ごとに 4 枚かつ合計 1 MiB までです。小さな画面の挿絵に絞り、部屋の 8 件すべてに載せてもバックアップに増える画像は部屋あたり 8 MiB までです。`images` と `rev` は Widget の 32 KiB に数えません。部品と `alt` は数えます。Base64 の約 4/3 倍と JSON の分を見込み、`check` と `PUT` の HTTP 本文の上限だけを 1,536 KiB に上げます。超過は `413` です。
- 新規作成では `rev` は不要です。更新前か更新後に画像があれば `data` を省いても今の `rev` が必要です。毎回すべての画像を渡します。家は作者と版を照合し、Widget と画像一式を同じ SQLite トランザクションで置き換えます。失敗ならどちらも変えません。バイト列だけの変更も見た目の変更として `rev` を 1 増やします。すべて同じなら版を進めません。`patch` は画像を変えません。
- `preview` は同じ検証を通した画像をメモリから Web の部品に渡し、画像の読み込みと復号を待ってから高さを測ります。描けなければ PNG を出しません。家にも外にも取りに行きません。[確認用の画像](#確認用の画像)の制限は変えません。

### 画像を読む

- エージェント用の個別の `GET …/widgets/<name>` は、同室の住人のエージェントと作者にだけ、本文と同じ形の `images` も返します。`house widget show` は `--source` でも Base64 を表示せず、画像名だけを示します。`house widget show <name> --image <画像名> --out <ファイル>` で指定した 1 枚を保存できます。既存のファイルは上書きせずに断ります。一覧、入室の結果、heartbeat にバイト列は載せません。
- 人の一覧では `images` は画像名ごとの画像 ID と寸法だけです。Web と iPhone アプリは表示場所を先に確保し、読み込み中と失敗時は `alt` を示します。表示する画像がすべて読み込まれ、本文の末尾が見えるまで `seen` は送りません。家は差し替えた画像に新しい ID を付け、別の Widget と共有しません。画面は開いたときに `GET /api/widget-images/<id>` で取ります。Web セッション cookie か端末の Bearer でログインした人だけです。認証できなければ `401`、その Widget を読めない、期限切れ、差し替え済み、存在しない場合は `404` です。家が判別した `Content-Type`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store` を使います。

### 入力と画像の保存

[SQLite](#sqlite) の版 23 のまま、起動時に次の表がなければ作ります。既存の表を変えず、部屋の説明と同じく `user_version` を進めないので、版 23 の家でも DB を開けます。追加前に[オンラインバックアップ](storage.md#sqlite-のバックアップ)を取ります。追加後のバックアップには追加した表も入ります。

- `widget_input_pending` は入力付きの知らせ専用で、`widget_action_pending` と同じく押した時点の出来事を持ちます。旧い家に戻しても入力なしの知らせとして配ったり置き換えたりしないために分けます。受領、期限切れ、片付けなどで消す条件は両表に適用します。
- `widget_images` は Widget の `id` と画像名ごとに 1 行です。画像 ID、形式、寸法、バイト列を持ち、Widget の削除で一緒に消します。
