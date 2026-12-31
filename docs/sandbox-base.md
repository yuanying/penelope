# sandbox のベース image の契約

[ADR-0158](adr/0158-pin-the-sandbox-base-by-index-digest.md) で決めた分離後の契約である。分離前は [Dockerfile](../Dockerfile) の `sandbox` が依存の導入とアプリの組み込みを両方行う。

## ビルドの境界

| image | 含めるもの |
| --- | --- |
| `ghcr.io/yuanying/penelope-sandbox-base` | Debian と Node、開発・運用の道具と外部 CLI、Chromium と日本語フォント、切り抜き用の Python 環境と `isnet-anime` の重み |
| `ghcr.io/yuanying/penelope-sandbox` | ベースを継承し、runner と npm 依存、描き手と `cutout.py`、このリポジトリの CLI と起動スクリプト、skill、アプリの版と起動設定を加えたもの |

アプリの `VERSION`、ソース、npm の lockfile が変わってもベースは作り直さない。配置ごとの CA や秘密はどちらの image にも入れない。[Pod の形](pod.md) の UID 1000、HOME、起動時の CA の取り込み、Sentinel を通る通信は変えない。

`make images`、`make e2e`、PR の CI、脆弱性を調べる `main`、手動・週次・脆弱性対応のリリースは同じ `sandbox` をビルドする。`FROM` はベースの index digest を `ghcr.io/yuanying/penelope-sandbox-base@sha256:…` の形で一か所に固定する。個別のプラットフォームの digest や動く tag では選ばない。ベースを `make image-targets` に加えず、アプリの発行や `main` の掃除の対象にしない。

## 発行と切り替え

1. 初回は従来の `sandbox` をビルドできるまま、ベースの発行処理を先に `main` に入れる。以後も新しいベースを発行するだけでは、使うベースは変わらない。
2. `yuanying/penelope` の `main` に入ったコミットから、専用の GitHub Actions workflow で `linux/amd64` と `linux/arm64` を一つの index にして発行する。ベースの発行に必要な `packages: write` は発行ジョブだけに与える。未マージの PR や fork からコードや成果物を持ち込まない。
3. 発行に成功した run のリポジトリ、workflow、ref、コミットと出力の index digest を確認する。GHCR からその digest で両方の image をログインなしで取得し、`org.opencontainers.image.source` と `org.opencontainers.image.revision` を発行記録と照合する。tag やラベルだけを発行元の証明にしない。
4. 対象の依存と発行したコミットの入力が一致することを確かめ、run と digest を示した PR で `FROM` を切り替える。公開前、片方の欠落、発行記録の不一致や確認失敗のときは参照を `main` に入れない。初回も仮の digest を使わない。

## 更新と切り戻し

- [Renovate の検出対象](renovate-tools.md) と、Node と `setup-node`、Go と `go.mod` の版をそろえる更新を維持する。ベースの入力を変える PR では、固定済みのベースを使う通常のビルドとは別に変更後のベースも検証する。公開はしない。
- ベースに含める依存を変えたときは上の発行と切り替えを行う。上流の同じ tag の更新や Debian の修正は、リポジトリに差分がなくても取り込めるようにする。親 image を取り直し、古いインストール層のキャッシュを使わずに作り直す。外部 CLI やモデルのチェックサム検証は省かない。
- ベースの入力だけを変えても、固定した digest には修正が入らない。自動リリースを含め、未反映の変更を修正版として出さない。参照の切り替えをリリース対象の変更として扱い、[既存の判定](../.github/scripts/plan-release.sh) で自動リリースにならない場合は手動のリリース経路を使う。脆弱性の修正は `penelope-sandbox:main` と配る版の両方で確認する。
- 採用した index には付け替えない保持用の tag を残す。旧版も含め、配下の manifest、層、発行元を確認する記録ごと保つ。不具合時は以前の digest と対応する依存の指定に PR で戻す。切り替え時と同じ検証を行い、修正済みの脆弱性が再び入らないことも確認する。安全に戻せなければ修正したベースを発行する。既存のリリースは上書きしない。

## 切り替えの確認

両プラットフォームで完成した `sandbox` を UID 1000 で動かす。`house widget preview` が画像を描けることと、描き手が立ち絵を切り抜けることを確認する。`make images` の `probe` はモデルを読み込むところまでなので、切り抜きの出力も確かめる。

同じベースでアプリの版が違う二つの `sandbox` を比べる。各プラットフォームの manifest の `layers` の先頭に、ベースと同じ digest が同じ順に並ぶことを確かめる。通常更新では、新版にだけある層の圧縮サイズの合計を各プラットフォームで 100 MB 未満にすることを目標とする。前版の同じプラットフォームにない digest ごとに、新版の `size` を一度だけ足す。1 MB は 1,000,000 バイトとし、初回の切り替えとベース更新は目標の対象にしない。
