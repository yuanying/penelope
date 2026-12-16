# 0099. 家は全服・全ポーズの名前と見本の参照を status とは別に受け取る

- Date: 2026-12-04
- Status: Accepted（一部を [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) と [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) で置き換え）

## Context

家は、描画入力の照合に必要な全服・全ポーズの ID と指紋を受け取る。一方、写真用 status に名前と見本があるのは、いまの服と指名できるポーズだけである。絵の札からポーズの名前を読めるのは、在庫があるポーズに限られる。オーナーがまだ 1 枚もない服やポーズを見つけて注文するには、絵とは別に名前の一覧が要る。たんすの上限まで名前と全服の見本の参照を載せると、通常の会話配送も運ぶ同期の写真用 status の予算に収まらない。

## Decision

- 家は全服・全ポーズの名前、全服の見本の参照を、写真用 status と同じ確定済みの版から受け取る。ポーズの見本を家へ転送するのは引き続き指名できるポーズだけとする。名前や見本の有無は描画入力として扱わない。
- 一覧は、家が対応を示し、まだその版を持たないと知らせたときだけ、receivers が status と別に届ける。家は受理済みの写真用 status と版が一致する一覧だけを採用する。見本の転送も同期を待たせない。版の対応を確認できない場合は既存の写真用 status と見本に戻り、会話・起床・カメラは一覧の有無に依存させない。
- 服とポーズの正は配置の記憶のままで、家は閲覧用の写しだけを持つ。守る対象はその写しと見本である。登録は認証済みのその住人の要求に限り、全服・全ポーズの情報は家でオーナーと確認できた人に限って配る。確認できなければ登録または配布を断る。従来のいまの服の名前と見本の閲覧範囲は変えない。

### 本 ADR で決定しないこと

- 一覧の形式、転送の上限と再試行の扱い（委譲先: References の「たんすの一覧」と「家のプラグイン」）。

## Consequences

- 絵がまだない服やポーズも名前で選べる。名前が多い配置でも、会話の同期の本文を増やさない。
- status と一覧は同時には着かない。家が新しい版の一覧を受け取るまで、オーナーの在庫画面では一覧がないことを示す。既存のカメラはその間も写真用 status を使う。

## Alternatives Considered

- **毎回の status に全件分の名前と見本の参照を詰める。** 通常同期の上限を引き上げるか、服やポーズが多いときに一覧を切り捨てる必要がある。

## Related ADRs

- Superseded by（一部）: [ADR-0131 部屋と外出先で、相手のいまの様子はモデルへの要求にだけ添え、着替えは出来事として届ける](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md)（Decision のうち、いまの服の名前の閲覧範囲を変えない点。見本と一覧を配る範囲は変えない）。
- Related: [ADR-0092 服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)（記憶が正。着替えといまの服の閲覧範囲は変えない）。
- Related: [ADR-0094 ポーズの案は 1 つの一覧で育て、たんすとポーズの案を書くのは backend だけにする](0094-grow-poses-in-one-list-written-by-the-backend.md)。
- Related: [ADR-0096 立ち絵は sandbox の描き手がモデルを回さずに描き、在るべき在庫に近づける](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)（見本の生成）。
- Related: [ADR-0097 カメラは家から立ち絵を受け取り、撮った絵と捨てた絵を家に知らせる](0097-serve-the-camera-from-the-house.md)（既存の写真用 status はそのままにし、オーナー向けの一覧だけを別送する）。
- Related: [ADR-0100 オーナーは家で立ち絵の在庫を見て片付ける](0100-show-stock-to-the-owner-in-the-house.md)。
- Superseded by（一部）: [ADR-0120 たんすとポーズの案は記憶から出し、backend が SQLite と記憶の外の見本で持つ](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)（Decision の、服とポーズの正は配置の記憶である点。正は配置の backend になる。家が閲覧用の写しだけを持つ点は変えない）。

## References

- [家の契約](../../packages/contract/src/house.ts) の `HouseWardrobeView` と [たんすの契約](../../packages/contract/src/wardrobe.ts) の `WARDROBE_NAME_MAX`、`WARDROBE_OUTFITS_MAX`、`WARDROBE_POSES_MAX`（2026-12-04 確認）。名前は最大 40 文字、服とポーズは各 50 件。
- [家の仕様書の「写真用 status」](../house/agents.md#写真用-status)（2026-12-04 確認）。写真用 status は最大 25 KiB。
- オーナーの決定記録 `notes/stock-list-grill.md` の Q2（非公開、2026-12-04 確認）。
- 契約は [家の仕様書の「たんすの一覧」](../house/agents.md#たんすの一覧) と [receivers の仕様書の「家のプラグイン」](../receivers.md#家のプラグイン)。
