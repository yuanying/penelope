# 0109. 互換の分岐には消す版を書き、その版を出したら CI で落とす

- Date: 2026-12-07
- Status: Accepted

## Context

penelope の部品は同じ版で出す（[ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)）。しかし、同じ時に置き換わるわけではない。家を先に新版にし、その後に全配置を一度に新版にする（[ADR-0078](0078-route-replies-through-the-house.md) の Decision 項 4（認証した送信者の発言だけを受け、誤った相手に送らない））。iPhone アプリは TestFlight で別に配り（[ADR-0067](0067-distribute-iphone-builds-through-internal-testflight.md)）、古いアプリが端末に残る。家の SQLite、backend の記録、`/memory` のファイルは、それを書いた版より長く残る。

そのため、版の組み合わせは「足すだけで通す」形で決めてきた。新しい側は、相手が対応を示したときだけ新しい形を使い、示さなければ古い形に戻る。[ADR-0097](0097-serve-the-camera-from-the-house.md) の Decision 項 6（版の組み合わせは、足すだけにして順に上げる）、[ADR-0099](0099-send-a-wardrobe-catalog-separately-from-status.md) の Decision、[ADR-0104](0104-carry-events-with-other-turn-input.md) の Decision 項 2（通常の入力を優先し、同乗分には上限を置く）がこの形である。この文書では、相手の版が違うときのために置く分岐・確かめ・読み替えを、**互換の分岐**と呼ぶ。

互換の分岐を消す時を決めたのは、ADR-0078 の Decision 項 4 の「全配置が新版になったら、これらの互換の扱いを終える」だけである。この互換は、全配置が新版になった後も残っている。家は、`protocol` を送らない旧い同期に、旧版のプラグインが読める形で届け待ちを返す。旧い `house say` の受け口も残っている。その後の ADR は、相手の対応を確かめる手段を 1 本ごとに足した。`protocol` の番号と、起床・リアクション・人の status・写真用の status・たんすの一覧・同乗の配送を示すヘッダーである。アーキテクチャの点検では、家と配置の間だけで、相手の版を確かめる軸が 12 あった。どれも 9 日の間に足されたものである。うち 4 つは、いまのどの部品も送らない。

1 つずつは正しい分岐である。消す時が決まっておらず、思い出させる仕組みも無いので、分岐は増える一方になる。家の同期と立ち絵の描き手の読みにくさの大半は、ここから来ている。

オーナーは、切り戻しは 1 つ前の release までとし、互換の分岐には期限を入れると決めた。

## Decision

適用範囲は、このリポジトリの部品どうし、部品と iPhone アプリ、部品とディスクに残る形の間の互換の分岐である。家と配置、runner と backend、家の画面と家、アプリと家、家の SQLite・backend の記録・`/memory` に残る古い形を含む。外のサービス（Slack・GitHub・モデルの API など）の版への対応は対象外とする。相手の版を penelope が決められないためである。

### 1. 互換の分岐には、消す版を印で書く

- 互換の分岐を足す変更は、分岐のある場所に印を書く。印は、消す版と、何のための分岐かを持つ。
- 印は、コード・仕様書・台本のどれにも同じ形で書け、機械で読める形にする。
- 本 ADR より前に入った互換の分岐も、残すものには同じ決め方で印を付ける。

### 2. 消す版は、互換を入れた release の次の minor とする

- 家と全配置は同じ版にそろえて運用する。版が混ざるのは反映の間だけである。切り戻しは 1 つ前の release までとする。
- release N に入れた互換の分岐が相手にするのは、N より前の版だけである。N の次の minor を出した後は、その版も、切り戻し先の N も新しい形を話す。そのため、消す版は N の次の minor とする。
- iPhone アプリは別に配り、古いアプリが端末に残る。ディスクの記録は、書いた版より長く残る。この 2 つは版だけでは相手が新しくなったと言えないので、印の横に、相手が新しくなったと言える条件を書く。消す版の決め方は同じである。

### 3. 最新の release が消す版に達したら、CI が落ちる

- PR と main の CI は、最新の release の版が印の版以上なら落ちる。消す版を出した後の最初の run で気づく。最新の release の版は、release の tag から読む（[ADR-0037](0037-a-main-image-to-scan-and-a-vulnerability-fix-released-at-once.md)）。
- 落ちたら人が決める。分岐を消すか、残す理由を印の横に書いて版を延ばす。延ばすのも、ほかの変更と同じく PR を通す。
- release の workflow では落とさない。週次のリリースと脆弱性の直しのリリース（ADR-0037）は人が見ずに出るので、期限の来た分岐で止めると直しが出なくなる。
- 守る対象は、互換の分岐を消す時を人の記憶に頼らず思い出させることである。読めない印があれば落とす。期限が来ないまま残るからである。最新の release の版を読めないときも落とす。どの印にも期限が来ないことになるからである。
- 印の無い互換の分岐は、検査では見つからない。印を書くのは互換の分岐を足す人で、レビューで確かめる。

### 本 ADR で決定しないこと

- 印の書式、最新の release の版の読み方、検査の作り（委譲先: `.github/scripts/check-compat-expiry.sh` の冒頭の説明と、`AGENTS.md` の「Compatibility across versions」）。
- 本 ADR より前に入った互換の分岐のうち、どれを消し、どれに印を付けて残すか（委譲先: その分岐を足した ADR（ADR-0078・ADR-0097・ADR-0099・ADR-0104 ほか）と、その分岐を消す変更）。

## Consequences

- 互換の分岐ごとに消す時が書かれ、誰も覚えていなくても CI が思い出させる。消すときは、印で場所を探せる。
- 消す版を出した後の最初の PR は、関係の無い変更でも落ちる。Renovate の自動マージも、脆弱性対応の係の PR も、誰かが消すか延ばすまで止まる。延ばすだけなら印の 1 行を書き換えれば済む。
- CI が落ちるのは消す版を出した後なので、互換の分岐は消す版の release にはまだ入っており、消えるのはその次の release になる。消す版を出す前に急いで消す必要は無い。
- 2 つ以上前の release への切り戻しや、2 つ以上離れた版の部品の組み合わせは通らなくなる。家と全配置をそろえて上げる運用が前提になる。
- 印を書き忘れた互換の分岐は消す時が来ない。レビューで拾うしかない。
- CI の lint は release の tag を読むため、tag ごと取ってくる。

## Alternatives Considered

- **決まりを文だけで置く**: ADR-0078 の Decision 項 4 が「全配置が新版になったら終える」と文で決め、果たされなかった。消す時に誰かが思い出す仕組みが要る。
- **release の手順書に「出す前に期限の来た互換を消す」と書く**: bot のコミットだけの release は人が見ずに出る（ADR-0037）。手で tag を打つときも、どの分岐が期限かを探す手段が無い。
- **期限を日付で書く**: 互換の分岐が要らなくなるのは時間が経ったときではなく、相手の版が上がったときである。release が出ない間に日付で落ちても、切り戻し先がまだ古い形を話すので消せない。
- **release の workflow で落とす**: 期限の来た分岐が、週次のリリースと脆弱性の直しのリリースを止める。
- **何もしない**: Context のとおり、9 日で 12 軸が積もった。

## Related ADRs

- Related: [ADR-0154 夜に日記を要約し、最近の出来事と習慣を本体のセッションに引き継ぐ](0154-carry-recent-events-and-routines-into-the-main-session.md)。ディスクの記録は一つ前の版でも開ける形で足す。

- Related: [ADR-0078 `reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md)（Decision 項 4（認証した送信者の発言だけを受け、誤った相手に送らない）の「全配置が新版になったら、これらの互換の扱いを終える」を、本 ADR が消す版と CI の検査で言い直す。反映の順と、その項が決めた互換の中身は変えない）。
- Related: [ADR-0097 カメラは家から立ち絵を受け取り、撮った絵と捨てた絵を家に知らせる](0097-serve-the-camera-from-the-house.md)（Decision 項 6（版の組み合わせは、足すだけにして順に上げる））・[ADR-0099 家は全服・全ポーズの名前と見本の参照を status とは別に受け取る](0099-send-a-wardrobe-catalog-separately-from-status.md)・[ADR-0104 他の出来事で始まるターンにだけ同乗する配送を加える](0104-carry-events-with-other-turn-input.md)（Decision 項 2（通常の入力を優先し、同乗分には上限を置く））（互換の分岐を足す決め方。本 ADR は消す時を足す）。
- Related: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)（Decision 項 5（古い runner と組み合わさっても backend は壊れない）。runner と backend の互換の分岐）。
- Related: [ADR-0037 main への push ごとに image を `main` の tag で出し、脆弱性対応の係の PR がマージされたらすぐにパッチ版を出す](0037-a-main-image-to-scan-and-a-vulnerability-fix-released-at-once.md)（release の tag と、人が見ずに出る release）。
- Related: [ADR-0067 iPhone アプリは CI で署名し、TestFlight の内部テストだけに配る](0067-distribute-iphone-builds-through-internal-testflight.md)（アプリは部品と別に配る）。
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（部品は同じ版で出す）。

## References

- `packages/house/src/house.ts` の `legacyDelivery` と `sync` の `protocol` を送らない相手への分岐、`packages/house/src/server.ts` と `packages/house/src/input.ts` の `speechOf` の旧い `house say` の受け口、`packages/contract/src/house.ts` の `HOUSE_OWNER_WAKE_HEADER`・`HOUSE_REACTIONS_HEADER`・`HOUSE_PERSON_STATUS_HEADER`・`HOUSE_AVATAR_PHOTO_HEADER`・`HOUSE_WARDROBE_CATALOG_HEADER`、`packages/contract/src/events.ts` の `PENELOPE_EVENT_CARRY_HEADER`（2026-12-07 確認）: 残っている互換の分岐と、版を確かめるヘッダー。
- `.github/scripts/plan-release.sh`（最新の `vX.Y.Z` の tag の読み方）、`.github/workflows/ci.yml` の `lint`、`.github/workflows/release.yml`（2026-12-07 確認）。
- アーキテクチャの点検の記録（非公開、2026-12-06 確認）: 家と配置の間の確かめの軸の数と、どの部品も送らない 4 つ。
- オーナーの決定の記録（非公開、2026-12-07 確認）: 切り戻しは 1 つ前の release まで、互換の分岐に期限を入れる。
