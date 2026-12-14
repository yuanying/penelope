# iPhone のカメラの奥行きと接地影

[ADR-0119](adr/0119-hide-camera-figures-behind-nearer-things-by-lidar-depth.md) が決めた奥行きと接地影の仕様です。カメラの口と撮り方は[家と人の「カメラ」](house/people.md#カメラ)にあります。この仕様は家の口を変えず、アプリの中だけを扱います。色合わせと、接地影に重ねる投影影は[iPhone のカメラの色合わせと投影影](iphone-camera-light.md)で決めます。以下の型と操作は奥行きに関わる部分と通常の操作を示します。

言葉は ADR-0119 に合わせます。**距離**は立ち絵を置いたつもりのカメラからの距離（メートル）、**奥行きが効いている**は LiDAR のある iPhone で背面カメラを使い、奥行きの設定がオンで、深度が届いている状態です。

## 置き場所

| 置き場所 | 中身 |
| --- | --- |
| `apple/PenelopeCore` | 設定、距離、タップで測る依頼と結果、重なりの順、接地影の有無と形、Props。Foundation だけを使い、Linux でもテストします |
| `apple/PenelopeDepth`（新しい Swift package） | 深度の向きと切り抜き、タップ点の読み取り、隠しの画像、縁を保つ拡大、Vision の輪郭との組み合わせ、接地影の描画、写真の合成。CoreGraphics・Core Image・CoreVideo・Vision・ImageIO・UniformTypeIdentifiers を使い、UIKit と AVFoundation は使いません（立ち絵の WebP と写真の JPEG は ImageIO で読み書きする）。`PenelopeCore` に依存します。Vision の輪郭の要求が要るので、`platforms` は iOS 17 と macOS 14 以上にします（`PenelopePush` の iOS 16 と macOS 13 を写さない）。`apple/Makefile` の `apple-test` の macOS の分岐に `swift test --package-path apple/PenelopeDepth` を足します |
| `apple/PenelopePhone` | `PhoneCamera` のカメラの構成と深度の受け取り、ファインダーの隠しを画面に渡す部品、`CameraView`、`DemoCamera` と `DemoWorld` |

`PhoneCamera` は `AVDepthData` を `kCVPixelFormatType_DepthFloat32` の `CVPixelBuffer` に変え、センサーの向きのまま、画像を向ける `CGImagePropertyOrientation` と一緒に渡します。深度を回したり切ったりはしません（[座標の対応](#座標の対応)）。

`PenelopeCore` の型と `AppEffect` を変える変更は、同じ変更で `PenelopePhone` のコンパイルを通します。`RootComponent` の Effect の `switch` には新しい Effect の分岐を、`AppWorld` と `LiveWorld`・`DemoWorld` には引数の増えたメソッドを置きます。深度がまだ届かないうちは、それらは `CameraDepthSupport(lidar: false, live: false)` と `.none` を返し、`make apple-build` を壊しません。

## 端末の設定

- 奥行きと影のオン・オフを、`UserDefaults` にそれぞれ真偽値で置きます。「影」は接地影と投影影の共通の設定です。キーが無ければオンです。`bool(forKey:)` はキーが無いと `false` を返すので、キーの有無を見て読みます。
- Root はアプリの起動時に、撮った絵の印（`.camera(.restore(_:))`）と同じ `.loadHouse` の処理で設定を読み、`.camera(.restorePreferences(_:))` で渡します。設定は Mediator だけが変えるので、起動後は状態の写しがいつも最新です。
- 設定を変えたら、Mediator が `.storeCameraPreferences(_:)` を出します。

## 状態機械（PenelopeCore）

### 型

名前は案です。同じ振る舞いを保てば変えてかまいません。

```swift
public struct CameraPreferences: Equatable, Sendable {
	public var depth = true
	public var groundShadow = true
}

/// Root がカメラを始めるたびに返す。lidar は向きによらず、端末に背面の LiDAR 深度カメラがあるか。
public struct CameraDepthSupport: Equatable, Sendable {
	public let lidar: Bool
	public let live: Bool
}

public struct CameraDistance: Equatable, Comparable, Sendable {
	public static let nearest = 0.5, farthest = 5.0, standard = 2.0
	public let meters: Double
	public init(meters: Double)
	public init(position: Double)
	public var position: Double
	public var occluderLimit: Double
}

/// フィルム（3:4 のファインダーと写真）の左上を原点に、右と下へ 0...1。範囲の外は端に寄せる。
public struct CameraPoint: Equatable, Sendable {
	public let x: Double
	public let y: Double
}

public enum CameraDepthReading: Equatable, Sendable {
	case meters(Double)
	case beyond
	case none
}

/// rect は楕円の外接矩形。blur はぼかしの標準偏差で、フィルムの幅を 1 とする。
public struct CameraShadow: Equatable, Sendable {
	public let rect: CameraRect
	public let blur: Double
	public let opacity: Double
}
```

- 足すもの: `CameraState.preferences`（カメラを閉じても残る）、`CameraSession.depthSupport`、`CameraSession.probe`（タップで測る依頼。番号、点、対象の立ち絵、結果、消える時刻）、`CameraSession.probeNumber`（`shotNumber` と同じく、その画面で増え続ける番号。`probe` を捨てても戻さない）、`CameraSession.Figure.distance`（既定は `standard`）、`CameraNote.depthUnavailable`。
- `CameraCaptureLayer` に `distance: CameraDistance?` と `shadow: CameraShadow?` を足します。奥行きが効いていなければ、どちらも `nil` です。
- `CameraEvent` に `restorePreferences(CameraPreferences)`、`depth(Bool)`、`groundShadow(Bool)`、`distance(String, CameraDistance)`、`measure(CameraPoint)`、`measured(UUID, Int, CameraDepthReading)` を足し、`hardware` に `CameraDepthSupport` を足します。
- `AppEffect.cameraHardware` に `depth: Bool` を足し、`storeCameraPreferences(CameraPreferences)` と `measureCameraDepth(UUID, Int, CameraPoint)`（`camera.measured` を返す）を足します。

### 距離

- 範囲は 0.5〜5.0 m、新しい立ち絵の既定は 2.0 m です。範囲の外は端に寄せ、有限でない値は既定にします。
- 上限の 5.0 m は LiDAR の測れる距離です。それより奥に置いても隠れ方は変わりません。下限の 0.5 m より手前に、立ち絵とカメラの間に入る物はまずありません。
- 既定の 2.0 m は、全身の既定の置き方（フィルムの高さの 0.68）で身長 1.6 m の人が写る距離に近い値です。背面の広角カメラ（35 mm 判換算 24 mm、4:3）の縦の画角を約 72° とすると、約 1.6 m になります。
- スライダーの位置 `p`（0...1）と距離は対数で対応させます。`meters = nearest × (farthest / nearest)^p`。近いほど細かく動かせます。今の値では `0.5 × 10^p` です。
- `occluderLimit` は `meters − max(0.15, 0.1 × meters)` です。この深度より手前の物だけが立ち絵を隠します。

### 奥行きが効いている条件

次のすべてを満たすときです。判定は 1 か所に置きます。

- `facing == .back`
- `preferences.depth`
- `depthSupport.live`
- `hardware.canShoot`

`depthSupport.lidar` はスイッチを出すかだけを決めます。

### 出来事と裁定

| 出来事 | 受ける条件 | 変わること | Effect |
| --- | --- | --- | --- |
| `restorePreferences(p)` | いつでも | `preferences = p` | なし |
| `open` | 今の条件 | 今のとおり | `cameraHardware(id, facing: .back, depth: preferences.depth)` |
| `hardware(id, status, support)` | `id` が開いている画面 | `hardware` と `depthSupport` を置き換える。背面で `preferences.depth` かつ `support.lidar` で、`status.canShoot` なのに `support.live` でなければ `note = .depthUnavailable`。そうでなければ、`note` が `.depthUnavailable` のときに消す | なし |
| `flip` | `hardware.canShoot`（Demo の `.demo` も含む）、シャッター中でない | 向きを替え、`hardware = .starting`。`note` が `.depthUnavailable` なら消す | `cameraHardware(id, facing: 新しい向き, depth: 新しい向きが背面 && preferences.depth)` |
| `depth(on)` | `depthSupport.lidar`、背面、`hardware.canShoot`、シャッター中でない。さらに `on` が `preferences.depth` と違うか、`on` が真で `depthSupport.live` でない（LiDAR で始められなかった後のやり直し） | `preferences.depth = on`、`hardware = .starting`。`note` が `.depthUnavailable` なら消す | 設定が変わったときだけ `storeCameraPreferences`。`cameraHardware(id, facing: .back, depth: on)` |
| `groundShadow(on)` | 奥行きが効いている | `preferences.groundShadow = on` | `storeCameraPreferences` |
| `distance(figure, d)` | 奥行きが効いている、その立ち絵が並んでいる | その立ち絵の `distance = d` | なし |
| `measure(point)` | 奥行きが効いている、選んでいる立ち絵がある | `probeNumber` を 1 進め、`probe` を（その番号、点、選んでいる立ち絵、結果なし、今 + 2 秒で消える）にする | `measureCameraDepth(id, 番号, point)` |
| `measured(id, 番号, r)` | `id` と `probe` の番号が合う | `.meters(m)` は `distance = CameraDistance(meters: m)`、`.beyond` は `farthest`、`.none` は変えない。`probe` に結果を入れ、今 + 1.5 秒で消える | なし |
| `tick` | `probe` の消える時刻を過ぎた | `probe = nil` | なし |
| `moveForward`、`moveBackward` | 奥行きが効いていない | 今のとおり | なし |

- どの出来事の後でも、`probe` の対象の立ち絵が `figures` に無いか、奥行きが効いていなければ `probe = nil` にします。`clear`、`select` での解除、材料の更新での退出、`flip`、`depth`、深度の止まった `hardware` は、この 1 つの規則で印を捨てます。捨てた後に届いた `measured` は番号が合わず、距離を変えません。
- `place` と `frame` は距離を変えません。
- `measured` は、タップした時点で選んでいた立ち絵に入れます。その後に選び直しても変えません。
- 今の時刻は `monotonicNow` です。開いている間は今の `cameraTick` が 0.5 秒ごとに `tick` を出すので、印を消すための新しい Effect は要りません。

### 重なりの順

- Props の `layers` とシャッターで固定する `CameraCapture.layers` は、描く順（奥が先）に並べます。
- 奥行きが効いていれば、距離の降順の安定ソートです。同じ距離なら `figures` の順を保ちます。
- 奥行きが効いていなければ `figures` の順です。距離の順で `figures` を並べ替えません。

### 接地影の有無と形

- 奥行きが効いていて、`preferences.groundShadow` がオンで、層の実際の構図（全身だけの絵やポーズで全身にしたものを含む）が `.full` の層だけが影を持ちます。
- 形は `CameraShadow` を作る 1 つの関数で決め、Props とシャッターの両方で使います。立ち絵の矩形を `r`（`CameraRect`）、距離を `d` とします。

| 値 | 式 | 意味 |
| --- | --- | --- |
| 潰れ `k` | `0.6 × 1.4 / √(1.4² + d²)` | 目の高さ 1.4 m から距離 `d` の床を見下ろす角度の正弦を 0.6 倍したもの。頭打ちさせず、距離の範囲の全域で遠いほど小さい（0.5 m で約 0.56、2.0 m で約 0.34、5.0 m で約 0.16） |
| 横幅 `W` | `0.4 × r.height` | 立ち絵の高さの 0.3 倍の横幅を、フィルムの幅を 1 とした値にしたもの（`0.3 / 0.75`） |
| 縦の長さ `H` | `W × k × 0.75` | フィルムの高さを 1 とした値 |
| 中心 | `x = r.x + r.width / 2`、`y = r.y + r.height − 0.3 × H` | 絵の下端の中央より少し上 |
| `blur` | `0.15 × W` | |
| `opacity` | `0.45` | 中心で背景を 45% 暗くする |

係数は実機で見た目を確かめて調整してかまいません。式の形と、影の形を 1 か所で決めることは変えません。

### Props

| Props | 出すとき | 中身 |
| --- | --- | --- |
| `depth` | `depthSupport.lidar` | 押したら `.depth(!on)`。`on` は、背面で `hardware == .starting` の間は `preferences.depth`、それ以外の背面では `preferences.depth && depthSupport.live`、前面なら `false`。LiDAR で始められなかったらオフに見え、押すとそのままやり直す。押せるのは背面で `hardware.canShoot` かつシャッター中でないとき。前面では `hint` に「前面カメラでは使えません」 |
| `distance` | 奥行きが効いていて、選んでいる立ち絵がある（絵の有無によらない） | 住人の名前、`CameraDistance`、表示「2.4 m」、VoiceOver の値「2.4 メートル」、位置から `.distance(id, _)` を作る関数 |
| `measuresTaps` | 奥行きが効いていて、選んでいる立ち絵がある | 真偽値と、`CameraPoint` から `.measure(_)` を作る関数 |
| `probe` | `probe` がある | 番号、点、表示（下記）。番号が変われば画面は印を出し直す |
| `groundShadow` | 奥行きが効いている | メニューの「影」。`Choice`（`.groundShadow(!on)` と `selected`） |
| `flip` | `hardware.canShoot`（Demo の `.demo` も含む） | 今のとおり |
| `arrangement` | 今のとおり | 奥行きが効いている間は「一つ手前へ」「一つ奥へ」を入れない |
| `Layer.distance`、`Layer.shadow` | 層ごと | `CameraCaptureLayer` と同じ値。場所取り（絵が無い層）には隠しも影もかけない |

- Props は `Equatable` な値なので、表の「作る関数」はクロージャの欄ではなく、`CameraProps.Layer.placed(dragX:dragY:scale:)` と同じく構造体のメソッドにします。
- タップの印の表示は、結果待ちなら無し、`.meters(m)` なら「2.4 m」、`.beyond` なら「5 m より奥」、`.none` なら「距離を測れませんでした」です。
- `CameraNote.depthUnavailable` の 1 行は「奥行きを使えませんでした。平面で合成します。」です。
- 距離の表示は小数 1 桁です。ロケールに依らない形で作ります。

## 深度と合成（PenelopeDepth と PenelopePhone）

### カメラの構成

- 奥行きを使うとき（背面、`depth: true`、LiDAR あり）:
  - 入力は `AVCaptureDevice.default(.builtInLiDARDepthCamera, for: .video, position: .back)` です。
  - 縦横比が 4:3 で、`DepthFloat16` か `DepthFloat32` の深度形式を持つ映像形式を候補にします。ビニングの有無は問いません。候補ごとに、画素数が最多の対応深度形式を選びます。
  - 映像形式は次の順に比べます。
    1. 対応する最大フレームレートが毎秒 30 フレーム以上、次に 24 フレーム以上。
    2. 選んだ写真寸法の長辺が 4096 画素以下のものを優先し、同じ区分の中では面積が大きいもの。
    3. 8 ビットの 4:2:0 バイプレーナ形式を 10 ビット HDR などより優先。
    4. ファインダーに使う映像は短辺 1080 画素以上、次に 480 画素以上を優先し、同じ区分の中では面積が小さいもの。短辺が 480 画素未満の候補同士では面積が大きいもの。
  - 写真寸法は、長辺 4096 画素以下の対応寸法から面積が最大のものを選びます。該当する寸法がなければ全対応寸法から選びます。この規則は広角と前面でも使います。
  - 出力は `AVCaptureVideoDataOutput` と `AVCaptureDepthDataOutput`（`isFilteringEnabled = true`、`alwaysDiscardsLateDepthData = true`）を `AVCaptureDataOutputSynchronizer` で束ね、今の `AVCapturePhotoOutput` に `isDepthDataDeliveryEnabled = true` を足します。深度の配信は出力をセッションに足した後で有効にします。
- 形式を手で選ぶので、奥行きを使う間は `sessionPreset = .inputPriority` です。今の `PhoneCamera.configure` は向きが同じなら何もしませんが、この判定は向きと奥行きの組で行います。
- 使わないとき: 今の `builtInWideAngleCamera` と `.photo` のプリセットに戻し、深度の出力を外し、写真の深度の配信を切ります。映像の出力は[色合わせ](iphone-camera-light.md#背景を受け取る経路)に使います。
- 入出力の切り替えはカメラのキューの上で `beginConfiguration` と `commitConfiguration` の間に行います。ファインダーが一瞬止まってかまいません。
- 広角・前面の写真寸法は、`commitConfiguration` で `.photo` プリセットを反映した後の `activeFormat` から選び、写真出力に設定します。シャッターでは、写真出力の幅と高さがともに正の場合にだけ、その寸法を撮影の設定に渡します。
- 返す `CameraDepthSupport` の `lidar` は向きによらず LiDAR 深度カメラの有無、`live` は深度の出力が動いているかです。LiDAR の構成に失敗したら広角に戻し、`live: false` で `.ready` を返します。

### 座標の対応

- フィルムの座標は `CameraPoint` と同じく、3:4 のフィルムの左上が原点です。
- カメラの映像も深度もセンサーの向き（横長）で届きます。フィルムは、その画像を `CGImagePropertyOrientation` のとおりに回し、中央を 3:4 に切ったものです。
- ファインダーとタップでは、`PhoneCamera` がファインダーの接続の角度から向きを決めます。背面カメラを縦に持つと 90° で `.right` です。深度の出力の接続には回転を頼みません。
- 4:3 の形式を選ぶので、回した映像は 3:4 で、切り抜きはありません。縦横比が違うときは、映像と深度をそれぞれ中央で 3:4 に切ります。AVFoundation は深度を映像と同じ画角に合わせて届けるので、同じ正規化座標で対応します。
- 写真では、`PhoneCamera` が `AVCapturePhoto.depthData` を回さずに渡し、写真のメタデータの EXIF の向き（無ければ `.up`）を添えます。`applyingExifOrientation` は使いません。使うと、この関数と二重に回ります。写真そのものも同じ向きで読み、同じ 3:4 に切ります（今の `CameraPhotoRenderer` が `kCGImageSourceCreateThumbnailWithTransform` で読むのと同じ向き）。
- 回転と 3:4 の切り抜きは `PenelopeDepth` の 1 つの関数だけが行い、ファインダー、タップ、写真のすべてで使います。

### タップ点の距離

1. 0.5 秒以内に届いた深度のフレームが無ければ `.none` を返します。奥行きが効いていないときも `.none` です。
2. 点を深度の画素に対応させ、そのまわりの 5×5 画素を読みます。有限で 0 より大きい値だけを数えます。
3. 数えた値が 9 個未満なら `.beyond` です。中央値が `CameraDistance.farthest` より大きければ `.beyond`、そうでなければ `.meters(中央値)` です。

### 隠しの値

深度 `z` の点で立ち絵がどれだけ見えるかは、次の `V(z)` で決めます。ファインダーと写真で同じ値を使い、係数は `PenelopeCore` の 1 か所に置きます。

- `L = occluderLimit`、`b = 0.05`（m）として、`V(z) = smoothstep(L − b, L, z)` です。`z ≤ L − b` なら隠れ（0）、`z ≥ L` なら見えます（1）。
- 有限でない深度、0 以下の深度、`farthest` より奥の深度は「いちばん奥」で、`V = 1` です。

### ファインダーの隠し

- 同期した映像と深度のフレームごとに、次の順で隠しを作ります。
  1. 写真と同じく `DepthImage.expandedNormalized` で映像を手掛かりに縁を保ち、深度をフィルムの 480×640 へ一度だけ広げます。層ごとに可視度を拡大しません。
  2. 広げた深度をメートルに戻し、距離を持つ層ごとに `V(z)` を計算します。[投影影](iphone-camera-light.md#背景から板を引く)もこの深度を使います。
  3. 同じ層の前の可視度と半分ずつ混ぜて、ちらつきを抑えます。その層の距離が変わったら混ぜずにやり直します。
- 隠しは立ち絵と、その接地影・投影影にかけます。
- 追いつかなければ古いフレームを捨て、待ち行列にためません。深度が 3 人分あっても、オーナーの iPhone で毎秒 24 回以上の更新を目安にします。
- 深度が 0.5 秒届かなければ隠しを外し、平らに戻します。
- 隠しの画像は Props に入れません。`CameraPresentation` が今 `AVCaptureSession` を渡しているのと同じく、木の外の部品として画面に渡します。画面はその部品に層ごとの ID・矩形・距離・影を渡し、隠しの画像を受け取ります。指で動かしている間とスライダーを動かしている間は、手元で動かした矩形と距離を渡します。

### 写真の隠し

シャッターでは、距離を持つ層が 1 つでもあり、かつ出力の `AVCapturePhotoOutput.isDepthDataDeliveryEnabled` が真のときだけ、写真と一緒に深度を頼みます（`isDepthDataDeliveryEnabled = true`、`isDepthDataFiltered = true`、`embedsDepthDataInPhoto = false`）。出力の側が偽のまま設定に真を入れると AVFoundation が例外で落ちるので、そのときは深度を頼まず、平らに合成します。

1. 写真の深度を[座標の対応](#座標の対応)のとおりに回して切ります。深度が無ければ、平らに合成します。
2. 広げる前に、有限でない値、0 以下の値、`farthest` より奥の値を、すべて `farthest + 1`（m）に置き換えます。`NaN` がまわりの画素に広がらず、「いちばん奥」のまま残ります。置き換えた深度を、写真を手掛かりに出力の解像度（長辺 4096 の 3:4）まで縁を保って広げます。広げる間は浮動小数点の形式のまま、色空間の変換をせず（Core Image の作業色空間を使わない）扱い、1 を超えるメートルの値を切り捨てません。
3. 切り抜いた写真に、Vision の `VNGeneratePersonInstanceMaskRequest` と `VNGenerateForegroundInstanceMaskRequest` を回し、人ごと、物ごとの輪郭を出力の解像度で受け取ります。人は 1 人ずつ前後が違うので、1 枚にまとめる `VNGeneratePersonSegmentationRequest` は使いません。
4. 層ごとに、まず深度から隠し `H = 1 − V(z)` を作ります。次に輪郭ごとに、輪郭の内側（少し削った範囲）の深度の 10 パーセンタイル `p10` と 90 パーセンタイル `p90` を `L` と比べます。数えるのは 2 で置き換えた後の値なので、無効な画素と 5 m より奥の画素は `farthest + 1` として数えます。輪郭は、まるごと奥のものをすべて先に当て、まるごと手前のものをすべて後に当てます。人と物の輪郭は重なることがあり、順が逆だと奥の輪郭が手前の隠しを削ります。
   - `p90 < L`（輪郭がまるごと手前）: `H = max(H, 輪郭)`。輪郭どおりにくっきり隠します。
   - `p10 ≥ L`（まるごと奥）: `H = H × (1 − 輪郭)`。輪郭の内側の深度のにじみを消します。
   - それ以外（奥行きの途中にまたがる、長い机など）: 深度の `H` のままにします。
   - 輪郭の外（机、手すり、床など、Vision が切り出さない物）は深度の `H` のままです。
5. 層ごとに影と立ち絵に `1 − H` をかけます。全員の影を背景に一度だけ乗算し、続けて立ち絵を奥から順に描きます（[重ねる順](iphone-camera-light.md#重ねる順)）。

- Vision が失敗したら、4 の輪郭の手順を飛ばします。
- どの段階で失敗しても、平らな合成に戻して写真を作ります。深度のために `takePhoto` を失敗させません。
- 保存する写真は合成した JPEG だけで、深度を埋め込みません。

### 接地影の描き方

- `CameraShadow` の楕円を黒で塗り、`blur` の標準偏差でぼかし、中心の濃さを `opacity` にして、背景に乗算で重ねます。
- ファインダーでも写真でも、接地影は投影影と同じく背景だけに落とします。奥の立ち絵の上にも重なりません。

## 画面

### 配置

390×844 pt を最小の基準にします。今の `CameraView` では、ファインダーの幅は `min(幅, 高さ × 0.75)` で、この大きさでは高さで決まり、左右に黒い余白が残ります（見積もり）。足すものは、ファインダーの高さを減らさない場所に置きます。

```text
┌────────────────────────────────────────┐
│ [×]           カメラ      [▣ 奥行き] [⋯] │ ヘッダー
│   ┌────────────────────────────────┐   │
│   │                                │   │
│   │                                │   │
│   │         立ち絵           奥 ┃  │   │
│   │                             ┃  │   │ ファインダー（3:4）
│   │   ◎ 2.4 m            2.4 m ●  │   │ 右端に縦のスライダー
│   │   タップの印                ┃  │   │
│   │         ▒▒▒ 接地影     手前 ┃  │   │
│   └────────────────────────────────┘   │
│  (なし) (そら✓) (ゆき+)                  │ 顔の列
│  そら · 青いジャケット · 新しい絵 2       │ 状態の 1 行
│  [ 全身 | 膝から上 | バストアップ ]       │ 構図
│  [写真][⟲]        (◯)       [次][ポーズ] │ シャッター
└────────────────────────────────────────┘
```

### 奥行きのスイッチ

- ヘッダーの右、メニュー（`ellipsis.circle`）の左に、記号と「奥行き」の文字のカプセルを置きます。題の「カメラ」は中央のままにします。今のヘッダーは左右対称の `HStack` で題を中央に置いているので、題を別の重ね（`ZStack` など）で中央に置き、大きい文字の設定でも題とカプセルが重ならないようにします。
- オンは白地に黒の文字（構図の選択と同じ）、オフは薄い白地に白の文字、押せないときは不透明度 40% です。
- `Props.depth` が無ければ出しません。

### 距離のスライダー

- `Props.distance` があるときだけ、ファインダーの右端の内側（端から 8 pt）に縦に出します。触れる幅は 44 pt、溝はファインダーの高さの 30% から 90% までです。
- 上が奥（5.0 m）、下が手前（0.5 m）です。写真の床は奥ほど上に写るので、指の向きと床の向きが合います。溝の両端に小さく「奥」「手前」と出します。
- つまみの左に今の距離（「2.4 m」）をカプセルで出します。溝の後ろに黒 35% のカプセルを敷き、明るい背景でも読めるようにします。
- 縦に置く理由は 3 つです。ファインダーの高さを減らさない。右手の親指が届く高さにある。上下の向きが手前と奥に合う。
- 指で動かしている間は手元で距離を動かし、ファインダーの隠しに渡します。離したときに `.distance` を 1 回送ります（立ち絵を指で動かすのと同じ）。重なりの順は離したときに変わります。
- ほかの立ち絵の距離は溝に出しません。44 pt の幅に名前は入らず、どちらが手前かはファインダーの重なりで分かるからです。

### タップの印

- `Props.probe` の点に、白い輪を 16 pt から 44 pt へ広げて消える印（約 0.6 秒）を出し、点の 28 pt 上に表示のカプセルを出します。カプセルはファインダーの内側に寄せます。
- 結果待ちの間は輪だけを出します。番号が変わったら印を出し直します。消す時刻は Mediator が決めます。

### メニュー

- 「光になじませる」の次に「影」（チェックの付く項目）を置きます。`Props.groundShadow` があるときだけです。調整できるときはその下に「光の向き」を置きます。
- 奥行きが効いている間は、Props が「一つ手前へ」「一つ奥へ」を入れません。「写真から外す」と「この立ち絵を捨てる」は今のとおりです。
- 「光になじませる」が常にあるので、メニューは立ち絵が無くても開けます。

### 操作の優先順位

ファインダーの中の操作は、上から順に受けます。

1. スライダーの触れる範囲: スライダーだけが受けます。
2. 立ち絵の矩形（今と同じ当たり判定）での指で動かす・つまむ操作は、今のとおり `place` です。
3. タップは、`Props.measuresTaps` が偽なら今のとおりです（矩形に当たれば `focus`、背景なら何もしない）。真なら、層ごとに受けずファインダー全体で 1 回だけ判定します。描く順の後ろ（手前）から奥へ層を調べ、場所取りの箱か、絵の不透明度が 0.1 以上の画素に最初に当たった層に `focus` を送ります。どの層にも当たらなければ `measure` を送ります。手前の立ち絵の透明な余白の下にある奥の立ち絵も、これで選べます。

当たり判定には隠しの画像を使いません。手前の物に隠れた部分も、絵の画素として扱います。

### VoiceOver

| 要素 | 名前 | 値・操作 | 識別子 |
| --- | --- | --- | --- |
| 奥行きのスイッチ | 「奥行き」 | 値「オン」「オフ」。前面では説明に「前面カメラでは使えません」 | `camera.depth` |
| 距離のスライダー | 「<名前>の距離」 | 値「2.4 メートル」。上げると位置を 0.05（約 12%）奥へ、下げると手前へ。1 回ごとに `.distance` を送る | `camera.distance` |
| タップの印 | なし | 結果が届いたら表示を読み上げる | `camera.probe` |
| メニューの「影」 | 「影」 | 選ばれているかを示す | `camera.groundShadow` |

背景のタップで測る操作は VoiceOver では使いません。距離はスライダーで決められます。立ち絵の層の調整（大きさ）は今のとおりです。

## 検証

### PenelopeCore のテスト

`PenelopeCoreTests` の `CameraTests` で、次の振る舞いを 1 つずつ確かめます。

- 設定を復元しないで開くと、深度つきでカメラを頼む。
- 奥行きを切り替えると、設定を保存し、その設定でカメラを頼み直す。閉じて開き直しても設定が残る。
- LiDAR の無い iPhone では、スイッチ・スライダー・接地影を出さず、撮る層に距離も影も無い。
- 前面ではスイッチがオフで押せず、奥行きが効かない。背面に戻すと、覚えていた設定でカメラを頼む。前面に切り替えても設定は変わらない。
- LiDAR があり設定がオンでも、深度が届かなければ奥行きが効かず、1 行で知らせる。
- 新しく並べた立ち絵の距離は既定の距離で、スライダーの値は範囲に収まる。
- 指で動かす・つまむ・構図を変えても距離は変わらない。
- 背景のタップは、奥行きが効いていて立ち絵を選んでいるときだけ測る依頼になる。
- 測った結果は、タップしたときに選んでいた立ち絵に入る。`.beyond` は上限の距離、`.none` は距離を変えない。古い番号の結果は捨てる。印は時間が過ぎると消える。
- 対象の立ち絵を外すか、向きや奥行きを切り替えると印が消え、その後に届いた結果は距離を変えない。切り替えてから測っても、前の結果に取り違えない。
- LiDAR で始められなかった後、スイッチはオフに見え、押すと設定を書き換えずにカメラを頼み直す。始められたら 1 行が消える。
- 奥行きが効いている間、層と撮る層は距離の降順で、同じ距離は元の順。切ると手動の順に戻る。
- 奥行きが効いている間、「一つ手前へ」「一つ奥へ」を出さず、届いても順を変えない。
- 接地影は全身の層にだけ付き、「影」をオフにすると付かない。全身だけの絵で全身になった層にも付く。
- 影の形は、距離が遠いほど縦が短く、横幅は距離で変わらない。

### PenelopeDepth のテスト

`make apple-test` が macOS で回す `swift test` で、作りものの深度と立ち絵で確かめます。Vision そのものはテストせず、輪郭を与えて組み合わせを確かめます。

- 左上だけ値の違う深度で、フィルムの点が回した深度の正しい画素に対応する。ファインダーの向きと写真の EXIF の向きの両方で確かめる。
- タップ点の中央値は外れ値と無効な値に引きずられない。無効な値が多いか 5 m より奥なら `.beyond`、深度が無ければ `.none`。
- 1.2 m の箱の向こう 2.0 m に置いた立ち絵は、箱の範囲だけ隠れる。
- 立ち絵の距離と同じ深度の床は、足元も影も隠さない。
- 5 m より奥と無効な深度は隠さない。
- 接地影は全身の層の足元だけを暗くし、手前の箱に影ごと隠れる。
- 輪郭がまるごと手前ならくっきり隠し、まるごと奥なら隠さず、またがれば深度に従う。重なった手前の輪郭と奥の輪郭では、手前の隠しが残る。
- 無効な値を含む深度を広げても、まわりの画素が無効にならず、その範囲は隠さない。
- 深度が無いと、今の平らな合成と同じ画像になる。

### Demo の場面とスクリーンショット

`DemoWorld` に、床と手前の机と奥の壁を描いた背景と、同じ形の作りものの深度（センサーの向きの横長、`DepthFloat32`。机 1.2 m、床は手前 0.8 m から奥 4 m、壁 6 m）を足します。背景も深度と同じセンサーの向きで描き、同じ `.right` を添えて、回した後のフィルムで机や床や壁が深度と画素ごとに重なるようにします。作りものの深度は、ファインダーの隠し・タップ・写真で本物と同じ部品を通ります。`-PenelopeCameraStage` に次の場面を足します。今の場面は LiDAR の無い iPhone として残します。

| 場面 | 見るもの |
| --- | --- |
| `depth` | 机の向こう 2.0 m の 1 人。脚が机に隠れ、足元に影がある。スイッチがオン、スライダーが出ている |
| `depth-group` | 手動の順と逆の距離の 2 人。距離の順に重なり、メニューに前後の入れ替えが無い |
| `depth-knee` | 膝から上の 1 人。隠れるが影は無い |
| `depth-probe` | 床をタップした直後。印と距離が出て、スライダーがその距離にある |
| `depth-beyond` | 壁をタップした直後。「5 m より奥」が出て、上限の距離にある |
| `depth-front` | 前面に切り替えた後。スイッチがオフで押せず、平らに重なる |
| `depth-off` | 奥行きをオフにした後。平らに重なり、メニューに前後の入れ替えがある |
| `depth-review` | 撮った写真を見返す。写真でも机に隠れ、影がある |

- Demo の LiDAR は `depth` で始まる場面だけ有りにします。前面の場面のために、`flip` を `.demo` でも受けます。
- カメラの画面はいつも暗い配色なので、スクリーンショットは 1 つの配色で足ります。Simulator は 390×844 pt の iPhone と、オーナーの iPhone と同じ大きさの iPhone の 2 つで撮ります。

### 実機の確認（TestFlight）

オーナーが自分の iPhone で確かめます。

1. 初めて開くと奥行きがオン。オフにして閉じ、開き直してもオフのまま。
2. 前面に切り替えるとスイッチがオフで押せない。背面に戻すと元の設定に戻る。
3. 机の向こうに置くと、脚が机の縁で隠れる。縁のちらつきと遅れが気にならない。
4. 椅子の脚や手すりのような細い物の縁で、隠れ方が破綻しない。
5. 自分の手を立ち絵の前にかざすと、手の形で隠れる。
6. 床をタップすると距離が入り、スライダーがその値に動く。遠い壁なら「5 m より奥」。
7. 接地影は全身にだけ出て、遠いほど潰れる。机に隠れると影も隠れる。メニューで影を消せる。
8. 2 人の距離を入れ替えると重なりが入れ替わる。奥行きを切ると手動の順に戻る。
9. 撮った写真の隠れ方がファインダーとほぼ同じ。シャッターから保存までが約 2 秒以内。
10. 10 分ほど開いたままで、発熱、電池の減り、ファインダーの滑らかさが許せる範囲。
11. LiDAR を指で塞ぐと平らに戻り、撮影は失敗しない。
