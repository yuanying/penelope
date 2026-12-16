# 0092. 服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る

- Date: 2026-12-03
- Status: Accepted（一部を [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)・[ADR-0121](0121-let-the-owner-and-allowed-agents-add-outfits.md) と [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) で置き換え）

## Context

オーナーは、家の iPhone アプリのカメラで写真を撮るときに、エージェントの立ち絵を重ねて一緒に写したい。撮る前にエージェントが何を着ているかを確かめ、その日や場面に合う服で撮りたい。

エージェントの姿は記憶の `/memory/avatar/appearance.yaml` にある（ADR-0036）。服はその `outfit`（絵を描くときのタグ）と `outfitName`（呼び名）の 1 組だけで、「いま何を着ているか」という状態は無い。服を替えると前の服の定義は消える。image の skill `self-portrait` は、自分の絵を描くたびに `outfit` を読む。

オーナーが選んだことは次のとおりである。

- 服は手持ちの一覧（たんす）から、エージェントが自分で選ぶ。起きたときにも、それ以外のいつでも着替えてよい。オーナーは着替えを頼める。
- カメラに出るのは、エージェントがいま着ている服の立ち絵だけである。オーナーがアプリで別の服に切り替えて撮ることはできない。
- 着替えても、服の定義は取っておく。
- オーナーはプロフィールで、いまの服の名前と見本の絵 1 枚を確かめる。着替えたら、エージェントのいる会話に 1 行出る。確かめた後に服が変わることは受け入れる。

用語を決める。**たんす**はエージェントが持つ服の一覧、**服**はその 1 項目（ID・名前・描くときのタグ）、**いまの服**はたんすの中でいま着ている 1 着、**見本**は服ごとに 1 枚の固定の絵である。**立ち絵**は写真に重ねる透過の絵で、持ち方は ADR-0095 が決める。

## Decision

### 1. たんすは記憶の `/memory/avatar/` に持つ

- たんすは `/memory/avatar/` の 1 つのファイルに、服の一覧と、いまの服の印を持つ。服の定義は、ID、名前、描くときのタグである。見本の絵も `/memory/avatar/` に置く。
- 服を足す、消す、着替えるのは、エージェントである。sandbox の CLI で行う。書き込みの確定のしかたは ADR-0094 の Decision 項 3（たんすとポーズの案を書くのは backend だけ）に従う。
- オーナーが服を選ぶ口は作らない。オーナーは会話で頼む。
- いま着ている服は消せない。着替えても、ほかの服の定義と見本は残る。

### 2. いまの服は status の一部にする

- いまの服（ID と名前）は、気分と同じく status の一部である（ADR-0068、ADR-0070）。ターンの始まりの知らせ、heartbeat、`wake`、家への status の写しに出る。metrics には出さない。
- エージェントは新しいセッションでも、ターンの始まりの知らせで自分がいま何を着ているかを知る。起きたときに服を選ぶかは、エージェントに任せる。image の skill が CLI の使い方を教える。
- 家は、気分を見せるのと同じ範囲の人に、いまの服の名前と、あれば見本を見せる（ADR-0087 の Decision（出かけているエージェントの気分などは、そのオーナーのプロフィールにだけ出す））。エージェント向けの家の API には足さない。

### 3. 着替えたことは、エージェントのいる会話に 1 行残す

- backend は確定した着替えごとの ID・発生時刻と服を届ける。家は同じ変更を重ねて記録せず、着替えたときの会話（部屋、外出先の会話、オーナーとの 1 対 1）を確かめられる場合だけ 1 行残す。確かめられなければ別の会話に出さない。見本の有無や描き手の稼働に依存しない。
- 着替えの出来事は、人の画面の履歴と流れにだけ出す。ほかのエージェントには配送せず、未読にも通知にも数えない。

### 4. `appearance.yaml` の服はたんすに移す

- `appearance.yaml` の `outfit` と `outfitName` をやめ、服の正をたんすだけにする。`self-portrait` も、いまの服をたんすから読む。体の線、LoRA、`keep`、場面の例は `appearance.yaml` に残す。
- すでにある服は、たんすが無い場合だけ移す。たんすがすでにあればその選択を変えない。移す前後で `self-portrait` が描く服は同じである。ほかの欄や未確定の手編集を巻き込まず、移行途中で止まっても服を失わない。
- リポジトリの基本のアバター（`assets/avatars/`）は、最初からたんすの形で持つ。

### 適用範囲

- 本 ADR は 1 つの配置の 1 人のエージェントの服に限る。サブエージェントは服を持たない。
- `appearance.yaml` が無い（決まった姿を持たない）エージェントは、たんすも立ち絵も持たない。

### 本 ADR で決定しないこと

- たんすのファイルの形、ID の形、上限、CLI の引数（委譲先: [たんすと立ち絵の仕様書](../wardrobe.md)）
- 着替えの出来事の型と、古いアプリへの出し分け（委譲先: [家の仕様書](../house.md) の「着替えの出来事」、ADR-0097）
- ほかのエージェントに着替えを知らせるか、ほかのエージェントからいまの服が見えるか（委譲先: 必要になったときの新しい ADR）
- 場面や天気から服を勧める仕組み（委譲先: エージェントの判断。必要になったときの新しい ADR）

## Consequences

- エージェントは何着も服を持ち、着替えても前の服を失わない。オーナーは撮る前に服を確かめられる。
- 服の正が 1 か所になる。自分の絵と立ち絵で服がずれない。
- 一方で、`appearance.yaml` の `outfit` を直接読む配置の道具やオーナーの skill は、移した後は服を読めなくなる。配置は、移す版に上げる前に読む先をたんすへ替える。
- backend は `/memory/avatar/` のたんすを読み、起動のときに書く。ADR-0036 の「読むだけ」より、backend が記憶に触れる範囲が広がる。
- オーナーが確かめた後で、撮る前にエージェントが着替えることがある。着替えの 1 行で気づける。
- 履歴と現在の服は別に届く。移動や切断の前後で会話を確かめられない着替えは、プロフィールに新しい服が出ても会話に行を残さない。

## Alternatives Considered

- **`appearance.yaml` の `outfit` をいまの服として残し、たんすは別に持つ**: 服の定義が 2 か所になり、着替えのたびに 2 つのファイルを合わせる必要がある。ずれたとき、自分の絵と立ち絵の服が食い違う。
- **いまの服を backend の SQLite に持つ**: 気分と同じ持ち方になるが、たんすのファイルと 2 か所で合わせることになる。服はエージェントが育てるアバターの一部なので、記憶の履歴に残す。
- **家が status の差だけで着替えの行を作る**: 連続した着替えが 1 回の同期にまとまると間の服が落ちる。移動と重なると別の会話に出るため、確定した変更と当時の会話を照合する。
- **既にある記憶を、エージェントが skill を読んで自分で移す**: 配置ごとにモデルの強さが違い、YAML の書き換えを任せると壊れる配置が出る。機械的に 1 回移す。

## Related ADRs

- Superseded by（一部）: [ADR-0131 部屋と外出先で、相手のいまの様子はモデルへの要求にだけ添え、着替えは出来事として届ける](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md)（Decision 項 2（いまの服は status の一部にする）と項 3（着替えたことは、エージェントのいる会話に 1 行残す）のうち、エージェントに服の名前を見せず、着替えも届けない点）。
- Supersedes（一部）: [ADR-0036 アバターは記憶の中で育て、最初の 1 回だけ backend が選んだアバターを写す](0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md) の Decision 項 3（backend は読むだけで、確かめない）のうち、backend が `/memory/avatar/` に書くのは最初の写しだけである点。たんすへ移す 1 回と、ADR-0094 の操作の確定が加わる。表情のアイコンの扱いは変えない。
- Related: [ADR-0006 記憶は `/memory` の形を保ち、検査をやめ、コミットだけを sandbox の外で行う](0006-memory-kept-compatible-without-checks-committed-outside.md)（固定のファイル名は変えない。たんすは `avatar/` の中に足す）
- Related: ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる
- Related: [ADR-0068 眠気は backend が 1 つの値にし、元の事実と並べてターンの始まりと heartbeat に渡す](0068-sleepiness-as-one-value-with-its-facts.md)（status と、渡す先）
- Related: [ADR-0070 気分は `mood` で自分で決め、次に変えるまで続く](0070-a-mood-she-sets-that-lasts.md)
- Related: [ADR-0087 住人のプロフィールに最後の表情を出し、外出中の詳しい様子はオーナーだけに見せる](0087-show-resident-profiles-with-owner-only-details.md)（いまの服を見せる範囲）
- Related: [ADR-0093 気分に表情を 1 つ添え、次に変えるまで続ける](0093-add-a-face-to-the-mood.md)
- Related: [ADR-0094 ポーズの案は 1 つの一覧で育て、たんすとポーズの案を書くのは backend だけにする](0094-grow-poses-in-one-list-written-by-the-backend.md)
- Related: [ADR-0095 立ち絵は使い切りの在庫として家が持ち、そのエージェントのオーナーにだけ配る](0095-keep-single-use-standing-pictures-in-the-house.md)
- Related: [ADR-0097 カメラは家から立ち絵を受け取り、撮った絵と捨てた絵を家に知らせる](0097-serve-the-camera-from-the-house.md)
- Related: [ADR-0099 家は全服・全ポーズの名前と見本の参照を status とは別に受け取る](0099-send-a-wardrobe-catalog-separately-from-status.md)（全服の名前と見本の写し。）
- Related: [ADR-0098 家は立ち絵の一回限りの注文を持ち、描き手は自動補充の後で描く](0098-draw-one-time-stock-orders-after-replenishment.md)（注文は服の選択や着替えとは別。）
- Superseded by（一部）: [ADR-0120 たんすとポーズの案は記憶から出し、backend が SQLite と記憶の外の見本で持つ](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)（Decision 項 1（たんすは記憶の `/memory/avatar/` に持つ）のうち置き場所と書き込みの確定のしかた。Decision 項 4 の旧欄 `outfit` を移すこと。Alternatives Considered の「いまの服を backend の SQLite に持つ」を退けた理由。いまの服を status に載せる Decision 項 2 は変えない）。
- Superseded by（一部）: [ADR-0121 オーナーと許したほかの配置も、エージェントのたんすに服を足せる](0121-let-the-owner-and-allowed-agents-add-outfits.md)（Decision 項 1 の「服を足す、消す、着替えるのは、エージェントである」と「オーナーが服を選ぶ口は作らない」のうち、服を足す・消す部分。着替えるのは引き続き本人だけである）。
- Related: [ADR-0122 服とポーズは ID を変えずに直せる](0122-edit-outfits-and-poses-in-place.md)（いま着ている服も、着替えずに直せる）。
- Related: [ADR-0123 服を贈ってよい送り手は、贈る前に相手のたんすの服の一覧を読める](0123-let-allowed-senders-read-the-wardrobe-before-giving.md)（「本 ADR で決定しないこと」の「ほかのエージェントからいまの服が見えるか」に答える。受ける配置が許した送り手にだけ、たんすの服の一覧といまの服の印が見える）。

## References

- `assets/avatars/natsumi/appearance.yaml`（このリポジトリ、2026-12-03 確認）: 服は `outfit` と `outfitName` の 1 組である。
- `packages/runner/image/skills/self-portrait/SKILL.md` の「appearance.yaml」（このリポジトリ、2026-12-03 確認）: 自分の絵は `body` の後に `outfit` を置いて描く。
- [backend の仕様書の「アバター」](../backend.md#アバター)（2026-12-03 確認）: 移行前の最初の写しは起動のときに `avatar/` だけをコミットする。
- [receivers の仕様書の「家のプラグイン」](../receivers.md#家のプラグイン)（2026-12-03 確認）: status の写しは、1 サイクルが済んで 2 秒後に次を送る。
- オーナーの決定記録 `notes/avatar-photo-grill.md` の Q2・Q8・Q11 と追記（非公開、2026-12-03 確認）。
