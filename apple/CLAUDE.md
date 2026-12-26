# iPhone のアプリ（`apple/`）の作り方

> すべてのコンポーネントを Root からなる階層構造下に置き、各コンポーネントは MVP パターンの
> Passive View として描画に関わるパラメータだけを操作し、動作は Chain of Responsibility で
> イベントをバブリングさせて、ステートマシンとして振る舞う Mediator に裁定させること。

この一文がこのディレクトリの規約である。以下はそれを、判断に使える形に開いたものである。
この構造の理由は [ADR-0063](../docs/adr/0063-native-iphone-app-with-a-passive-view-tree.md) にある。
[ADR-0080](../docs/adr/0080-connect-the-iphone-app-to-the-house.md) に従い、アプリは一つの家に接続し、配置ごとの一覧や接続は残さない。
画面の手本は [家の仕様書の「人の画面」](../docs/house/screen.md) と [`packages/house-web`](../packages/house-web/) のスマートフォン幅の表示。
iPhone では部屋に 1 回で戻れるよう、Web の下の行の代わりに標準のタブバー（家・承認・DM・自分）を置く。
`Navigation` が選択中のタブと家・DM で最後に開いた会話を持つ。同じタブをもう一度押すと、家は間取りに、DM は一覧に戻る。
自分のプロフィールはタブで、ほかの住人のプロフィールはシートで開く。配色は [デザインの手引きの「9. theme」](../docs/design/README.md#9-theme) に従う。
通信には [家の仕様書](../docs/house/people.md) の人の画面と iPhone 向けの API を使う。個人のページは家の資格を渡さず Safari で開く。
`penelope://auth` はアプリが開始した `ASWebAuthenticationSession` だけで受ける。`Info.plist` に URL scheme を登録しない。

## 1. Root からなる階層構造

- 画面に出るものはすべて `Component`（`TreeComponent<AppEvent>`）として木に属し、根は `RootComponent` ひとつである。
  親が子を作り、子は親を弱く持つ。`adopt` で親子にし、木の形は生涯変わらない。
- 間取り・会話・アプリの設定などの画面は Root の直下の子にする。画面固有のメニューやシートはその画面の子にする。
  画面の中でイベントを出す部分（見出しの釦、一覧の行、入力欄など）は、さらにその子にする。
  イベントがどこから出たかを、木の上の場所で言えるようにするためである。
- **木の外から個々のコンポーネントを掴まない。** アプリが持ってよいのは Root だけで、`AppDelegate` もそれしか持たない。
  画面を足すときは、Root の子として作り、Root から描画パラメータを渡す。
- SwiftUI へは `ScreenModel` で渡す。これは Root が書き View が読む受け渡しの箱であり、状態ではない。

## 2. Passive View（MVP）

- View が受け取るのは、**自分の描画パラメータ（Props）と、イベントを出す口（`EventSink`）だけ**である。
- **View にドメインの型を渡さない。** `AppState` や API の答えの型を View の引数にしない。
  件数・本文・時刻の書き方・有効かどうかまで、すべて Props にして渡す。
- View の中の分岐は「この値をどう描くか」に限る。「次に何が起きるべきか」を決めない。
  状態で変わる釦は、文言と出すイベントを Props（`ActionProps`）に入れ、View はそれを描いて投げるだけにする。
- 状態に依らない固定の見出し（「間取り」など）とアクセシビリティの名前は View に置いてよい。
  **状態で変わる文言は Props に入れる。**
- Props に固定の大きさ（px）を入れない。文字は Dynamic Type に従わせる。
- View は状態を持たない。SwiftUI の `@State` は、描画に閉じたものに限り、理由をコメントに書く
  （入力メソッドの変換中の下書きのように、OS の側にあるべきもの）。
- Props は値型で `Equatable` にし、**`AppProps` の純粋関数だけが作る。** 導出は `PenelopeCore` に置き、テストする。
  Root は Props が変わったときだけ描き直す。

## 3. Chain of Responsibility

- 利用者の操作は `AppEvent` として、**それが起きたコンポーネントから** `dispatch` する（View はそのコンポーネントの `sink` に投げる）。
- コンポーネントが処理しなければ、そのまま親へ渡る。Root まで上がったものは Mediator へ渡る。
- **途中で握りつぶしてよいのは、自分の描画パラメータだけで完結するものに限る。** 既定は「握りつぶさない」。
  `handle` の既定は `false` であり、いまこれを `true` にしているのは Root だけである。
  握りつぶす箇所を作るなら、理由をコメントに書く。
- 外から来る出来事（家の応答と SSE、ログインの結果、保存したものの読み出し、通知、アプリが前に出た・裏に回った）も、
  同じ `AppEvent` の形で Root から Mediator へ入れる。**入口を 2 本にしない。**
- イベントは 1 件ずつ順に裁定する。Effect が次のイベントを生むので、Root は入れ子にせずに待ち行列に積み、最後に 1 回だけ描く。

## 4. ステートマシンとしての Mediator

- `AppMediator.reduce` は `(State, Event) -> (State, [Effect])` の純粋な関数である。
  **UIKit・SwiftUI・ネットワーク・`UserDefaults`・Keychain・`Bundle`・今の時刻に依存しない。** `PenelopeCore` に置く。
- `AppMediator` はセッションの更新後に `Navigation` を裁く。会話・プロフィール・シート・設定・家を外す確認を変えるのはこの段だけである。
  ほかの段は確定した遷移を読み、会話の記録と下書きは `TalkState`、画像キャッシュは `MediaCache` に置く。
- `AppState` から Props を導出する。**`AppProps` の外で Props を作らない。**
- `AppEffect` は外の世界への指示である。**実行するのは Root だけ**であり、Mediator は実行しない。
  結果が要るものは、Root がイベントにして返す。Effect を足すときは、返るイベントを Effect の説明に書く。
- 今の時刻・暦・乱数（ID）は Root がイベントに入れて渡すか、生成器を差し込む形にする。Mediator の中で `Date()` や `UUID()` を呼ばない。
- 見せ方（アニメーション、シートの出し入れの動き）は Root と View が持つ。Mediator が決めるのは「何が出ているか」だけである。

## `PenelopeCore` は Foundation だけ

`PenelopeCore` が import してよいのは Foundation だけである（UIKit・SwiftUI・Security・AuthenticationServices・CryptoKit を import しない）。
CI が Linux で `swift test` を回すので、破るとそこで落ちる。OS に触る部分はアプリの側のアダプタに置き、Core には
値と、その読み書きの形（組み立てる・読む）だけを置く。

## ファイルの置きどころ

| 置き場所 | 中身 |
|---|---|
| `PenelopeCore/Sources/PenelopeCore/Tree/` | `TreeComponent<Event>`（木とバブリング）、`EventSinkOf<Event>`、iPhone の別名 `Component`・`EventSink` |
| `PenelopeCore/Sources/PenelopeCore/App/` | `AppEvent`・`AppEffect`・`AppState`・`AppMediator`（裁定。段を `stages` の順に通す）・`AppProps`（Props の型と導出）。画面の移り（`Navigation`）、画像のキャッシュ（`MediaCache`）。機能の段（会話 `Talk`、カメラ `Camera`、位置 `Location`、通知 `Push`、起こす `WakeControl`、人の status `PersonStatus`）ごとの状態・裁定・Props |
| `PenelopeCore/Tests/PenelopeCoreTests/` | Mediator・Props の導出・木の伝播のテスト |
| `PenelopePhone/PenelopeApp.swift` | アプリの入口と、Root を持つ `AppDelegate` |
| `PenelopeCore/Sources/PenelopeCore/Wire/` | 家とやりとりする形: 家への要求ごとの方法・経路・body と、答えの状態コードの読み方（`HouseRequest`）、`GET /api/house` の答え、SSE の読み方、ログインの URL と body。要求を組み立てて答えを読むだけで、通信はしない |
| `PenelopePhone/Components/` | Root（`RootComponent`）と各画面のコンポーネント、受け渡しの箱（`ScreenModel`） |
| `PenelopePhone/World/` | Root が Effect を実行する先（`AppWorld`）: 保存（UserDefaults）・Keychain・ログイン（`ASWebAuthenticationSession`、PKCE）・HTTPS と SSE。DEBUG の偽の世界（`DemoWorld`） |
| `PenelopePhone/Views/` | SwiftUI の Passive View。色（`Palette`） |
| `PenelopeDepth/` | カメラの深度の座標変換、測距、隠し、色合わせ、接地影と投影影、写真の合成。`PenelopeCore` に依存し、UIKit と AVFoundation は使わない |
| `PenelopePush/` | 通知拡張とアプリで使う CryptoKit の復号と共有 Keychain |
| `PenelopeNotificationService/` | 通知の題と本文を復号結果で置き換える拡張 |
| `PenelopeWidgets/` | ロック画面のコントロールと丸いウィジェット |
| `PenelopeWidgetIntents/` | アプリとウィジェット拡張の両方に入る起動用 AppIntent |
| `Penelope.xcodeproj` | アプリと二つの拡張。ソースのフォルダは同期されるので、ファイルを足してもプロジェクトは変わらない |

名前の付け方は、画面のコンポーネントが `<名前>Component`、その View が `<名前>View`、その描画パラメータが `<名前>Props` である。
子のコンポーネントの名前は `"floor.header"` のように親から辿れる形にする。
木はイベントの型について汎用なので、Mac の画面を作るときは、同じ Core の上に自分の Event・State・Mediator・Props を持たせる。

## やってはいけない形

- View がドメインの型（`AppState` や API の答えなど）を受け取る。
- View が分岐で動作を決める（「未読があれば既読にする、なければ開く」を View で書く）。
- コンポーネントを木の外から掴む。Root 以外を `AppDelegate` やアダプタが持つ。
- `AppProps` の外で Props を作る。View の中で件数や文言を組み立てる。
- Mediator に I/O を持たせる。`URLSession`・`UserDefaults`・Keychain・`Bundle`・`Date()` を触る。
- 外の出来事を Root を通さずに Mediator へ入れる。入口を増やす。
- URL・名前・アバター・チーム ID をコードやプロジェクトに書く（家の URL はアプリの設定で指定し、署名のチームは各自が選ぶ）。

## build とテスト

リポジトリの根の `Makefile` が入口である。

```sh
make apple-test    # PenelopeCore（Linux・macOS）、PenelopeDepth と PenelopePush（macOS のみ）の swift test
make apple-build   # iPhone のアプリを simulator 向けに署名なしで build（Xcode の入った macOS）
```

- Mediator・Props の導出・木の伝播は、**すべて `PenelopeCoreTests` でテストする。** UI なしで確かめられることが、
  この構造を選んだ理由のひとつである。
- テストは先に書く。期待する入出力を書き、失敗を見てから実装する。実装に合わせてテストを書き換えない。
- 実機に入れるときは、Xcode で各自のチームを選ぶ。選んだチームをコミットしない。開発署名の実機は Debug（APNs sandbox）、TestFlight は Release（production）を使う。
- アプリのログインには HTTPS の家が必要で、ローカル開発用の HTTP の家では使えない。家に接続せず画面を見るには、DEBUG の build を起動引数 `-PenelopeDemo <場面>` で起動する。
  偽の世界（`DemoWorld`）が本物の Mediator の上で動き、家に接続しない。場面は `setup`（家の URL）、
  `wrong-address`（家ではない URL）、`login`（ログイン前）、`floor`（間取りと未読）。
  会話の場面は `room`（部屋）、`peek`（覗く）、`recipients`（宛先）、`undelivered`（届かなかった発言）、
  `direct`（DM）、`sleeping-direct`（寝ている相手）、`media`（画像と表情）、`offline`（切断中）。
  `dm-floor` と `dm-list` は家を離れた相手を含む未読と DM 一覧、`dm-room` は同室、`dm-detached` は家を離れた相手との DM を開く。
  `dm-leave` と `dm-join` は家から離す・家に戻す確認、`dm-stop` と `dm-resume` は停止・再開の確認、
  `dm-stopping` と `dm-resuming` は依頼から確定、`dm-stopped` は停止中、
  `dm-timeout` は停止の確認期限切れ、`dm-stale` は写しが古い相手との DM を開く。
  `approval-banner` は間取り、`approval-chat` は会話で承認の新着帯を表示する。
  `approval-chat` では自分の顔と一言も表示する。「DM」から「家」で元の会話に、もう一度「家」で間取りに戻る。
  `approval-dm` は DM 一覧を開き、タブバーの承認待ちと DM の未読を並べて確認できる。
  `approval-profile` はプロフィールの「窓口で見る」を 8 秒後に実行する。
  `approval-list` は承認待ちの一覧、`approval-detail` は依頼の詳細を開く。
  `approval-access` は期限付きの許可の詳細、`approval-stale` は写しの同期が途切れた一覧を開く。
  `approval-always` では「いつも許す」の範囲を確認した状態、`approval-receipt` では回答と配送の控えを確認できる。
  `reactions` ではリアクション付きの部屋を開き、チップの付け外し、長押し、検索、本文の `:name:` 表示を確認できる。
  `follow-end` では会話を開いたあとに画像付きの長文が届き、その後に「考えています…」が出て会話欄の高さが変わる。
  `profiles` の間取りでは、起きている住人、寝ている住人、外出中の担当住人、同期が切れた住人、人の顔からプロフィールを開ける。
  `outing-offer` ではプロフィールから同行を始められる。`outing-floor` は間取りの同行者と未読、`outing-chat` は外出先の会話、
  `outing-direct` は同行中の DM、`outing-closed` は閉じた履歴、`outing-return` は満員で入れなかった同行者の案内を開く。
  `owner-profile` は起きている相手のプロフィール、`owner-rooms` は満員の部屋を含む移動先の一覧、`owner-move` は移動の確認を開く。
  `owner-sleep` は就寝の確認、`owner-range` は起きる時刻が範囲外の確認を開く。`owner-pending` は依頼中から就寝まで、
  `owner-falling` は起床予定が指定より早いときの寝つく間、`owner-timeout` は確認の期限切れを示す。
  `owner-detached` は家を離れた相手との DM の上にプロフィールを開く。
  `wake-asleep` は眠っている住人のプロフィール、`wake-organizing` は記憶の整理中、`wake-confirmation` は起床の確認を開く。
  `wake-waiting` は受け付けから起床、`wake-timeout` は受け付けから期限切れまでの表示を確認できる。
  `person-status-floor` は間取りの人の眠りと、外出一覧で予定を過ぎた人の眠りを、一言とともに表示する。
  `person-status-profile` は「寝る」の起床予定をオンにした入力欄、`person-status-note` は一言の入力欄を開く。
  `person-status-asleep` は寝ている本人のプロフィール、`person-status-wake-plan` はその起床予定の編集欄を開く。
  `outing-owner-in-room` は本人が家の部屋にいるときの外出中の住人、`outing-agent-in-room` は部屋にいる住人のプロフィールを開く。
  `outing-unsupported` は同行を始め、家が `deployment-unsupported` で断った表示を開く。
  位置の共有は、設定の画面を `location-on`（この iPhone が送る）、`location-off`（送る端末が無い）、
  `location-moved`（別の iPhone が送る）、`location-permission`（位置の許可が使用中のみ）で開く。
  自分のプロフィールを `location-place`（外出先の地名と座標を頼んだ記録）、`location-missing`（地名がまだ無い）、
  `location-no-sender`（送る端末が無い）、`location-in-room`（家の部屋にいる）で開く。
  `location-simulator` は Simulator の位置を本物の取得（`PhoneLocation`）で読む。
  `camera` は透過の立ち絵と作りものの映像を使う。会話の「添付」から開くか、`-PenelopeCameraStage` に
  `open`、`one`、`group`、`knee`、`bust`、`poses`、`waiting`、`unavailable`、`review`、`profile`、`outfit`
  のいずれかを渡して目的の画面を開く。写真の合成と下書きは本物の処理を通すが、写真アプリには書かない。
  `depth`、`depth-group`、`depth-knee`、`depth-probe`、`depth-beyond`、`depth-front`、`depth-off`、`depth-review`
  では LiDAR のある端末として開く。作りものの深度を本番と同じ隠し・測距・写真合成に渡す。
  各場面の確認項目は [iPhone のカメラの奥行きと接地影](../docs/iphone-camera-depth.md#demo-の場面とスクリーンショット) を参照。
  `depth-light` は暖色の壁と床で光の向きを調整できる場面、`depth-light-review` は同じ場面で撮った写真を開く。
  確認項目は [iPhone のカメラの色合わせと投影影](../docs/iphone-camera-light.md#demo-の場面とスクリーンショット) を参照。
  `CameraPresentation` は `AVCaptureSession` と `CameraViewfinder` を Props の外で渡す。毎フレームの隠し、影、色合わせは `ScreenModel.props` や Mediator を通さない。
- 通知の復号は Apple の `CryptoKit` を使う `PenelopePush` に置く。アプリと通知拡張は App Group の Keychain では通知鍵だけを共有する。
  住人の顔は App Group コンテナのキャッシュで共有し、拡張はネットワークを使わない。
  実機の署名ではアプリと二つの拡張に同じ App Group を付け、アプリには Push Notifications と Communication Notifications を付ける。
  DEBUG の Simulator では `-PenelopeDemo push -PenelopePushDemoKey <Base64>` で、偽の家と使い捨ての P-256 秘密鍵を使える。
  `-PenelopeDemo approval-push` では同じ鍵の指定を使って、承認の窓口への通知を確認できる。
  `-PenelopeDemo outing-push` では同じ鍵の指定を使って、閉じた外出先の会話への通知を確認できる。

## 部屋の置きもの

- [家の Widget](../docs/house/widgets.md#iphone-アプリ) は会話の子 `talk.widgets` に置く。会話を残したままシートで開き、
  `foregroundConversation` から外す。並び順と見た版は家が持つ。本文を描けて末尾が見えた版だけを報告する。
- A2UI の Swift 版を使うのはアプリの `WidgetContentView.swift` だけ。本文を ID と版の組ごとに描く。
  `PenelopeCore` は本文の JSON のキーを変えずに渡す。ボタンは描いた版の `WidgetButtonProps` に、A2UI が解決した部品 ID と
  `context` を渡して押す。送信中と結果は `AppState.widgetActions` が部屋と置きものの ID ごとに持つ。
  入力欄の書きかけは `AppState.widgetForms` に置き、A2UI のデータに書かない。ボタンの動きが指定した欄だけを送る。
  `appearance_rev` が変わると前の書きかけをコピーか破棄の対象に移す。画像は `MediaCache` で開いた枠だけに残す。
  依存を更新するときは生成プラグインの変更を確認し、
  プロジェクトの revision と `Package.resolved` を一緒に更新する。
- `-PenelopeDemo widget-room` は居間に 3 件を置き、2 件に変更の印を付ける。`widget-read` は変更なし、
  `widget-one` は 2 件目だけ変更、`widget-eight` は題の一覧付きの 8 件、`widget-long` は長い繰り返し、
  `widget-peek` は覗いている書斎、`widget-errors` は更新が必要なものと描けないものを開ける。
- `widget-buttons` では「手伝う」で札が変わり、「続きを頼む」で作者への連絡を受け付ける。
  `widget-failure` は結果が分からないとき、`widget-changed` は「手伝う」より先に内容が変わったとき、
  `widget-verbose` は文言が長いボタンを確かめられる。
- `widget-inputs` では伝言を公開するか、用件、希望日、返事がほしいかを添えて作者に送れる。
  `widget-options` は 1 行の伝言と複数の用件、`widget-input-peek` は覗いている部屋、
  `widget-rewrite` は最初の送信で見た目が変わり前の書きかけが残る場面。
  `widget-images` は幅の広い画像、小さい画像、読めない画像、縦長の画像を並べる。
- `room-words` は住人が説明を書いた部屋の住人シートを開く。`room-words-error` は設定に戻す操作が失敗する。

## ロック画面のウィジェット

- 下の隅の「家を開く」コントロールは、アプリを前に出すだけ。コントロールセンターやアクションボタンにも置ける。
- 時計の下の丸いウィジェットには、選んだ住人の既定の顔を出す。顔が無ければ名前の頭文字にする。
  AppIntent がアプリを起動して住人 ID を Root に渡す。Mediator は現在の接続で受け取った家の間取りで行き先を決める。
  住人が部屋にいればそこに入り、すでに同じ部屋にいれば会話を、満員なら覗く画面を開く。外出中なら DM を開く。
  家にいない ID なら間取りを表示する。家が未設定かログイン前なら画面を変えない。
- 住人が未選択なら、ギャラリーの見本と配置後の両方に家のマークを出す。ロック画面の編集でウィジェットを押して住人を選ぶ。
- Root の Effect は、家の間取りを受け取ったときに住人の ID と名前を App Group の `PushAvatarCache` に置き、既定の顔を通知拡張と共用する。
  ウィジェット拡張は会話の本文・未読数・返事の冒頭を表示せず、家の認証情報を持たない。ネットワークも Keychain も使わない。
- DEBUG の Simulator では `-PenelopeDemo widgets` で、作りものの住人と顔を共有キャッシュに入れられる。
  実機で署名する手順は [TestFlight の準備](../docs/iphone-testflight.md#初回の準備) を参照。
