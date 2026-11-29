# iPhone アプリを TestFlight で配る

[iPhone TestFlight](../.github/workflows/iphone-testflight.yml) は、[ADR-0067](adr/0067-distribute-iphone-builds-through-internal-testflight.md)
に従い、内部テスト専用のビルドを App Store Connect にアップロードします。

## 初回の準備

1. Apple Developer の **Identifiers** にアプリ `io.github.yuanying.penelope.phone` と通知拡張
   `io.github.yuanying.penelope.phone.notifications` の App ID を登録します。両方で App Groups を有効にし、
   `group.io.github.yuanying.penelope.phone.notifications` を割り当てます。アプリだけで Push Notifications も有効にします。
2. App Store Connect で、アプリの bundle ID を選んで iOS アプリを作成します。**TestFlight → 内部テスト**でグループを作り、
   アプリにアクセスできる App Store Connect ユーザーを追加します。
3. GitHub の Actions Secrets に下の 5 つを登録します。API キーは Admin の Team Key を使います。
   開発用の provisioning profile には、チームに登録済みの実機が必要です。

| Secret | 内容 |
| --- | --- |
| `ASC_KEY_ID` | App Store Connect API キーの ID |
| `ASC_ISSUER_ID` | API キーの Issuer ID |
| `ASC_KEY_P8` | API キーの .p8 を base64 にしたもの |
| `APPLE_DEVELOPMENT_P12` | Apple Development 証明書と秘密鍵を含む .p12 を base64 にしたもの |
| `APPLE_DEVELOPMENT_P12_PASSWORD` | .p12 のパスワード |

## ビルドを配る

- **手動**: GitHub の **Actions → iPhone TestFlight → Run workflow** で `main` を選びます。
- **main への push**: アプリに含まれるファイル、`apple/Makefile`、配布設定が変わると実行します。PR では実行しません。
- **毎月 1 日（UTC）**: TestFlight のビルドは 90 日で失効するので、変更がなくてもビルドします。

archive は登録済みの Apple Development 証明書で署名します。この証明書は 1 年で失効します。
更新したら新しい .p12 とパスワードの Secrets を差し替えてください。export ではクラウド管理の配布用証明書で再署名します。
ビルドには `xcode-27` runner の Xcode 27.2 を使います。版は `1.0`、ビルド番号は run 番号です。
アップロード済みの run を再実行すると番号が重複するので、新しい run を開始してください。

初回は、両ターゲットの配布用 provisioning profile に App Group が含まれることを確認します。
App Store Connect の処理後に TestFlight からインストールし、家にログインして本文付きの通知が届くことを確認します。
`Phone.entitlements` は開発署名用の `development` のままです。TestFlight 版の `aps-environment` は配布署名で `production` になります。
