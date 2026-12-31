# sandbox のベース image の契約

[ADR-0158](adr/0158-pin-the-sandbox-base-by-index-digest.md) に従い、[Dockerfile](../Dockerfile) の `sandbox` は公開済みのベースを使う。取得できなければビルドを止める。同じファイルの `sandbox-base` ステージはベースの検査と発行に使う。

## ビルドの境界

| image | 含めるもの |
| --- | --- |
| `ghcr.io/yuanying/penelope-sandbox-base` | Debian と Node、開発・運用の道具と外部 CLI、Chromium と日本語フォント、切り抜き用の Python 環境と `isnet-anime` の重み |
| `ghcr.io/yuanying/penelope-sandbox` | ベースを継承し、runner と npm 依存、描き手と `cutout.py`、このリポジトリの CLI と起動スクリプト、skill、アプリの版と起動設定を加えたもの |

アプリの `VERSION`、ソース、npm の lockfile が変わってもベースは作り直さない。配置ごとの CA や秘密はどちらの image にも入れない。[Pod の形](pod.md) の UID 1000、HOME、起動時の CA の取り込み、Sentinel を通る通信は変えない。

`make images`、`make e2e`、PR の CI、脆弱性を調べる `main`、手動・週次・脆弱性対応のリリースは同じ `sandbox` をビルドする。`FROM` はベースの index digest を `ghcr.io/yuanying/penelope-sandbox-base@sha256:…` の形で一か所に固定する。個別のプラットフォームの digest や動く tag では選ばない。ベースを `make image-targets` に加えず、アプリの発行や `main` の掃除の対象にしない。

## ベースだけを試す

`make check-sandbox-base` は手元のアーキテクチャ用にベースをビルドし、UID 1000 でモデルを読み込む。`cutout.py` は標準入力で渡す。ベースの入力を変える PR では、[sandbox base](../.github/workflows/sandbox-base.yml) の `check` が amd64 と arm64 の各 runner で同じ検査を行う。GHCR にはログインしない。

`make sandbox-base-inputs` は、次の入力から作ったビルド用ディレクトリの内容を表す SHA-256 を出力する。

- `Dockerfile` の `# syntax` 行と `# BEGIN sandbox-base` から `# END sandbox-base` までの定義
- [fetch-tools.sh](../packages/runner/image/fetch-tools.sh) と [requirements.txt](../packages/drawer/image/requirements.txt)

検査と発行はどちらも[同じスクリプト](../.github/scripts/sandbox-base.mjs)でこのディレクトリを作る。ベースに新しいファイルを渡すときはスクリプトの入力と workflow の `pull_request.paths` に加える。入力の SHA-256 はリポジトリ内の指定を識別する。上流に更新があれば、同じ指定からでも別の index ができる。

## 発行と切り替え

1. ベースの入力を変えるときは先に変更を PR で `main` に入れる。この時点でも、新しいベースを発行しただけでも、使うベースは変わらない。
2. `yuanying/penelope` の Actions で [sandbox base](https://github.com/yuanying/penelope/actions/workflows/sandbox-base.yml) を開く。`Run workflow` で `main` を選び、実行する。`publish` だけが `packages: write` を持つ。PR の成果物は使わず、そのコミットから親 image を取り直し、キャッシュを使わずに `linux/amd64` と `linux/arm64` を一つの index にして発行する。保持用の `run-<run ID>-<attempt>` は再実行でも別の tag になる。
3. `publish` が成功した run の summary で、リポジトリ、workflow、`refs/heads/main`、コミット、入力の SHA-256、保持用 tag と index digest を確認する。発行ジョブはログインして検証するため、公開の確認にはならない。GHCR にログインしていない環境で、切り替え先のチェックアウトから次を実行する。値は summary の `Index` の `@` 以降と `Revision` で置き換える。

   ```sh
   make verify-sandbox-base DIGEST=sha256:... REVISION=...
   ```

   この検査は index から両方の manifest を選び、各 image を digest で取得する。`org.opencontainers.image.source`、`org.opencontainers.image.revision`、`io.github.yuanying.penelope.sandbox-base-inputs` をリポジトリ、発行コミット、手元の入力と照合する。tag やラベルだけを発行元の証明にしない。
4. PR で `FROM` の digest と直前の `# sandbox-base revision:` のコミットを一緒に切り替える。`pin` ジョブが匿名で上の検査を行い、`update` が両プラットフォームで下記の「切り替えの確認」を行う。PR 本文に発行元の workflow と run、ref、コミット、入力の SHA-256、保持用 tag、index digest、両プラットフォームの確認結果を残す。公開前、片方の欠落、発行記録の不一致や確認失敗のときは参照を `main` に入れない。

## リリースの判定

週次・脆弱性対応に共通の[自動リリースの判定](../.github/scripts/plan-release.sh)は、digest の切り替えをリリース対象の変更に含める。

- 対象コミットで `node .github/scripts/sandbox-base.mjs --check-pin` を実行する。`docker buildx imagetools inspect` で固定した index の両プラットフォームのラベルを読み、発行元と発行コミット、入力の SHA-256 が一致するときだけ従来の条件で自動リリースできる。前回の tag との比較ではないので、手動リリースを挟んでも未反映の変更を検出する。
- 不一致または判定不能なら、他の image を含めて自動リリースを止める。週次でも脆弱性対応でも、run の summary に理由、必要なベースの発行・切り替えと、手動で対象コミットに版の tag を付けて出す手順を示す。
- 手動で先に別の修正を出す場合も、sandbox に未反映の変更を tag やリリースノートで修正済みとしない。脆弱性の修正は `penelope-sandbox:main` と配る版の両方で確認する。

## 更新と切り戻し

- Renovate の自動更新から外すのは、`sandbox` の `FROM` に固定した `penelope-sandbox-base` の digest だけである。[ベースの依存の検出](renovate-tools.md)は維持し、Node と `setup-node`、Go と `go.mod` は引き続き組ごとに版をそろえて更新する。ベースの入力を変える PR では、固定済みのベースを使う通常のビルドとは別に変更後のベースも検証する。公開はしない。
- ベースに含める依存を変えたときは上の発行と切り替えを行う。上流の同じ tag の更新や Debian の修正は、リポジトリに差分がなくても取り込めるようにする。親 image を取り直し、古いインストール層のキャッシュを使わずに作り直す。外部 CLI やモデルのチェックサム検証は省かない。
- 採用した index には付け替えない保持用の tag を残す。旧版も含め、配下の manifest と層も保つ。発行時の run やログが消えた後は、採用した PR に残した発行記録と照合する。
- 不具合時は以前の digest と対応する依存の指定に PR で戻す。切り替え時と同じ検証を行い、修正済みの脆弱性が再び入らないことも確認する。安全に戻せなければ修正したベースを発行する。既存のリリースは上書きしない。

## 切り替えの確認

Linux の amd64 と arm64 でそれぞれ、OCI 出力に対応する Buildx の builder を選び、次を実行する。値は発行した index の digest に置き換える。

```sh
make check-sandbox-update DIGEST=sha256:...
```

両プラットフォームで完成した `sandbox` を UID 1000 で動かす。`house widget preview` が画像を描けることと、描き手が立ち絵を切り抜けることを確認する。`make images` の `probe` はモデルを読み込むところまでなので、切り抜きの出力も確かめる。

同じチェックアウトとベースから `VERSION=previous` と `VERSION=current` の二つの `sandbox` を `--no-cache` でビルドし、OCI 出力を比べる。各プラットフォームの manifest の `layers` の先頭に、ベースと同じ digest が同じ順に並ぶことを確かめる。通常更新では、新版にだけある層の圧縮サイズの合計を各プラットフォームで 100 MB 未満にすることを目標とする。前版の同じプラットフォームにない digest ごとに、新版の `size` を一度だけ足す。1 MB は 1,000,000 バイトとし、初回の切り替えとベース更新は目標の対象にしない。ベース以外の全層を取り直す場合の圧縮サイズも出力する。どちらもノードの実際の通信量ではない。
