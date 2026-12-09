# 0101. 家の発言に PDF を添えられる

- Date: 2026-12-04
- Status: Accepted

## Context

家の発言に添えられるのは、中身で判別した PNG・JPEG・GIF・WebP だけである（ADR-0078 の Decision 項 3）。オーナーが書類や資料をエージェントに読ませたくても、家の画面からは渡せない。

- 家の受信プラグインが届けた添付は、backend が種類を問わず `/sources/house/files/` に置く。画像でなければ送り手の付けた型を残す。runner は画像だけをターンに載せ、ほかは道として残す。エージェントは sandbox の道具で開く（`read` は画像と文字だけなので、PDF には poppler の `pdftotext`・`pdftoppm` を使う）。
- 家の発言の添付は、API でも iPhone アプリでも `images` の欄にある。欄の名前を変えると、アプリとの契約が壊れる。
- 家の画像は家のオリジンから返る。PDF をそのまま表示させると、PDF の中のスクリプトが家のオリジンで動くおそれがある。

## Decision

- 人の発言（部屋・1 対 1・外出先）には、画像に加えて PDF を添えられる。家は中身の先頭が `%PDF-` なら `application/pdf` とする。枚数と 1 つの大きさの上限は画像と同じ（4 つ、各 10 MiB）。欄は `images` のままにする。
- エージェントの `reply` は画像だけのままにする。
- 家は PDF を `Content-Disposition: attachment` と `Content-Security-Policy: sandbox` を付けて返す。ブラウザは表示せずに保存し、表示しても家のオリジンでスクリプトは動かない。
- 家の画面は PDF を画像として出さず、名前のリンクにしてダウンロードさせる。

### 本 ADR で決定しないこと

- iPhone アプリで PDF を送ったり開いたりすること。アプリは添付を画像として取りに行き、画像でない応答は取得の失敗として扱う。
- PDF 以外のファイル。必要になったときに決める。

## Consequences

- オーナーは家の画面から PDF をエージェントに渡せる。エージェントは `/sources/house/files/` の PDF を道具で読む。
- 家の DB に PDF の分だけ保存量が増える。
- iPhone アプリでは、PDF の添えられた発言の添付は表示できない。

## Alternatives Considered

- **`images` を `attachments` などに改める。** 意味は合うが、iPhone アプリとの契約が壊れる。
- **PDF を家のオリジンでそのまま表示する。** ブラウザの中で開けるが、PDF の中のスクリプトを家のオリジンで動かすおそれがある。

## Related ADRs

- Supersedes（一部）: [ADR-0078 `reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md) の Decision 項 3（家は発言と表情、画像の写しを一緒に持つ）のうち、人の発言の添付を画像に限る点。
- Related: [ADR-0080 iPhone アプリは家に接続し、家から通知する](0080-connect-the-iphone-app-to-the-house.md)。

## References

- 契約は [家の仕様書の「発言の表情と画像」](../house/agents.md#発言の表情と画像)。
- [backend の添付の型](../../packages/backend/src/sources.ts) の `mediaType` と [runner の画像](../../packages/runner/src/images.ts) の `inlineImages`（2026-12-04 確認）。
