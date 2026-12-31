# 0158. sandbox の重い依存を別の image に分け、index の digest で固定する

- Date: 2026-12-31
- Status: Accepted（未実装）

## Context

アプリの版を出すたびに、開発の道具、Widget を描く Chromium、立ち絵を切り抜く実行環境とモデルを sandbox に組み込む。ビルドの定義と切り抜き用の依存一覧が同じ 2 版で、層の内容を識別する値（digest）を比べた。どちらのプラットフォームでも、新しい版の圧縮サイズの約 9 割を、古い版にない層が占めた。ノードが実際に取得する量は、そこに残る層によって変わる。

一方、Debian のパッケージにはビルド時に更新を取り込んでいるものがある。重い層を固定すると、アプリを出し直すだけではその修正が届かない。

## Decision

- このリポジトリから、アプリの版に依存しない重い層を公開のベース image として別に発行する。ベースはビルドの入力であり、配置するのは従来どおり sandbox だけである。開発の道具は減らさず、切り抜きと Widget の描画も sandbox の中に残す。
- `linux/amd64` と `linux/arm64` の image を束ねる目録（index）の digest をリポジトリで一つに固定する。手元、CI、リリースはそこから対象の層をそのまま継承し、アプリの版ごとに変わる部分だけを重ねる。
- ベースの発行を、このリポジトリの `main` に入ったコードを使う専用の処理に限る。初回も更新時も、発行元と両方の image の公開を確かめるまで参照を切り替えない。固定したベースを取得できなければ、別の版で代用せずビルドを止める。
- ベースに含める依存の変更や OS の脆弱性対応では、ベースを作り直し、検証した digest に固定し直す。修正の有無はベースの発行ではなく、配る sandbox で確かめる。切り戻せるように、以前の digest でも取得できる状態を保つ。
- ADR-0037 の Decision 項 3（脆弱性対応の係の PR のマージですぐにリリースする）に条件を加える。リリース対象のコミットが指定するベースの入力を、固定した digest の発行に使った入力と比べる。不一致または判定不能なら、週次・脆弱性対応のどちらの自動リリースも止める。理由と手動で出す手順を示し、手動でも未反映の変更を修正済みとしない。

### 本 ADR で決定しないこと

- 層に入れるファイル、発行時の権限と確認方法、更新と切り戻しの手順、差分の測り方は、References の「sandbox のベース image の契約」で扱う。

## Consequences

前の版の層が残るノードは、通常の更新で重い依存を取り直さずに済む。初回の取得量は減らない。ベースの更新には発行と参照の変更の両方が要り、古いベースの保管も必要になる。

ベースの依存を直す PR をマージしても、ベースを発行して digest を切り替えるまで修正は届かない。この間は他の image の修正も自動では出ない。例えば Go の更新が Sentinel に先に反映されても、その修正をすぐに出すには手動のリリースが要る。

## Alternatives Considered

- リリースのたびに依存の入力からベースを選ぶ案では、手元や PR でも同じ選び方を再現する必要がある。特に、入力を変えずに OS の修正を取り込んだ前後を区別するには、入力とは別にどちらを使うか記録する必要がある。
- ビルドキャッシュだけに頼ると、キャッシュを失ったビルドで前の版と同じ層を使う保証がない。

## Related ADRs

- Related: [ADR-0001 1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md)
- Related: [ADR-0011 sandbox の image は開発の一式を持ち、汎用のユーザーの HOME で作業する](0011-a-full-dev-image-and-a-generic-user-home.md)
- Supersedes（一部）: [ADR-0037 main への push ごとに image を `main` の tag で出し、脆弱性対応の係の PR がマージされたらすぐにパッチ版を出す](0037-a-main-image-to-scan-and-a-vulnerability-fix-released-at-once.md) の Decision 項 3（脆弱性対応の係の PR のマージですぐにリリースする）のうち、週次と脆弱性対応に共通する自動リリースの条件。
- Related: [ADR-0096 立ち絵は sandbox の描き手がモデルを回さずに描き、在るべき在庫に近づける](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)
- Related: [ADR-0144 住人のエージェントは A2UI で Widget を組み、家の部屋に置ける](0144-let-residents-build-widgets-for-rooms-with-a2ui.md)

## References

いずれも 2026-12-31 確認。

- `ghcr.io/yuanying/penelope-sandbox` の `v0.62.0` と `v0.64.0` の各プラットフォームの manifest。後者の `layers` のうち前者にない digest の `size` は、amd64 で 835.6 MB 中 752.6 MB、arm64 で 818.8 MB 中 735.6 MB。両版の [Dockerfile](../../Dockerfile) の `sandbox` と [切り抜き用の依存一覧](../../packages/drawer/image/requirements.txt) に差分はない。
- [Tool version detection](../renovate-tools.md#limits) の「Limits」、[Renovate の設定](../../renovate.json) の `customManagers` と `packageRules`。
- [Pod の形の仕様](../pod.md) の「コンテナ」「網」「CA」、[切り抜き](../../packages/drawer/image/cutout.py) の `probe` と `cut`、[Widget の描画](../../packages/sandbox-tools/src/house-widget.ts) の `previewWidget`。
- [Makefile](../../Makefile) の `images` と `image-targets`、[CI](../../.github/workflows/ci.yml) の `main-image` と `main-image-cleanup`、[release](../../.github/workflows/release.yml) の `image`、[weekly release](../../.github/workflows/weekly-release.yml) の `plan` と `release`、[自動リリースの判定](../../.github/scripts/plan-release.sh) の `bots` と `ignore`、[Dockerfile](../../Dockerfile) の `sentinel-build` と `sandbox-go`。
- [sandbox のベース image の契約](../sandbox-base.md)
