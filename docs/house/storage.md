# 家の SQLite

家が SQLite に置く表とバックアップです。家の全体は[家のサーバー](../house.md)にあります。

## SQLite の外出情報

| 表 | 欄 |
| --- | --- |
| `location_senders` | `subject`、`device_id`。本人ごとに 1 行 |
| `owner_locations` | `subject`、`place`、`latitude`、`longitude`、`accuracy_m`、`measured_ms`。本人ごとに最新の 1 行 |
| `location_reads` | `id`、`owner_subject`、`agent_id`、`agent_name`、`requested_ms` |
| `outing_companions` | `owner_subject`、`agent_subject`、合流の `join_seq`。エージェントごとに最大 1 行 |
| `location_pending` | `id`、`owner_subject`、`recipient`、`body`（座標を含まない出来事）、`delivery`、`expires_ms`。`id` は受け手ごとの小文字の UUID |

外出先の会話には既存の `events`、`pending`、画像と既読の表を使います。`events` に本人の `subject` を入れる `outing_owner` 欄を足し、外出先以外では `NULL` とします。履歴と既読を引く stream は `outing.<本人の住人 ID>` です。会話が開いているかは `outing_companions` と本人の在室状態から判定し、別には保存しません。発言は履歴と届け待ちを同じトランザクションで確定します。同行の開始・終了や入室と、それに伴う外出先の記録・初回の既読位置・必要な届け待ちの削除も一緒に確定します。`return` で外出先の発言の届け待ちは消しません。

`agent_status.protocol` は移行で `CHECK (protocol = 2)` から `CHECK (protocol IN (2, 3))` に広げます。既存の `2` と `NULL` はそのまま引き継ぎます。外出先の会話に未対応の版で作られた同行は、対応を確認できていないため移行時に終了します。配置が 3 で同期した後、本人が同行を始め直せます。`protocol` 4 の同期でも、欄の形を変えずに `3` を書きます（[Status の写しと受領確認](agents.md#status-の写しと受領確認)）。

既存の `pending` に `joined_owner` を足します。本人の入室を同行者に届ける行は `1`、それ以外は `0` です。

- 家は測定から 24 時間以上たった位置と、要求から 30 日以上たった記録を返しません。起動時と、要求がない間も定期的に該当する行を削除します。期限切れで本人の表示が変わったら、その接続に `house` を送ります。
- 本人が入室したら、測定と位置の未受領分を消します。部屋に入ったこと以外は通知しません。家の設定で本人がオーナーでなくなったら端末の資格と送り手を外して位置を消します。同期で配送を返すときは、受け手がまだ本人のエージェントであることを確かめます。

## SQLite の立ち絵の表

写真用 status と見本の表は DB の版 13 で加わります。立ち絵の在庫の表は版 14 で加わり、版 13 の行を引き継ぎます。`wardrobe_catalogs` と `stock_orders` は版 15 で加わり、版 14 の行を引き継ぎます。

| 表 | 欄 |
| --- | --- |
| `agent_status`（既存） | `mood_face`、`outfit_id`、`outfit_name`、`outfit_changed_ms`、`avatar_revision` を足す。どれも `NULL` を許す |
| `agent_wardrobes` | `subject`、`outfit_id`、`outfit_sample`、`named_poses`（JSON）、`avatar_revision`、`source`（JSON）、`updated_ms` |
| `outfit_change_receipts` | `subject`、`change_id`、`expires_ms` |
| `wardrobe_samples` | `subject`、`sha256`、`size`、`created_ms` |
| `standing_pictures` | `id`、`subject`、`outfit_id`、`face`、`pose_id`、`pose_name`、`slot`、`full_only`、`source`、`upload_hash`、`size`、`created_ms`、`used_ms` |
| `standing_retired` | `id`、`subject`、`expires_ms` |
| `standing_images` | `id`、`picture_id`、`framing`、`width`、`height`、`size` |
| `standing_discards` | `subject`、`pose_id`、`framing`、`face`、`count`。捨てた数だけを持つ |
| `stock_state` | `subject`、`rev`、`retries`、`stock_full` |
| `stock_restore` | `min_issued_ms`。復元後の新規受理の下限を持つ 1 行 |
| `wardrobe_catalogs` | `subject`、`avatar_revision`、`outfits`（JSON）、`poses`（JSON） |
| `stock_orders` | `seq`、`id`、`subject`、`outfit_id`、`face`、`pose_id`（おまかせは `NULL`）、`count`、`remaining`、`created_ms` |

`standing_discards` の論理キーは `subject`・`pose_id`・`framing`・`face` です。顔なしは空文字で記録します。`stock_state.stock_full` は補充停止中の上限（バイト）を持ち、その上限を増やすと停止を解除します。停止していなければ `NULL` です。

- DB の版 18 で、着替えの配送用に `pending.delivery` に `carry` を加えます。表を作り直すときに、版 17 までの `now` と `batch` の届け待ちを `joined_owner` の印も含めて引き継ぎます。
- 着替えの出来事は既存の `events` に `kind` が `outfit` の行として入れます。部屋と外出先では、同じトランザクションで[着替えの配送](agents.md#着替えの配送)の届け先ごとに届け待ちを残します。DM の着替えには届け待ちを作りません。[配送に添えるいまの様子](agents.md#配送に添えるいまの様子)はどちらにも保存しません。
- 立ち絵と見本の画像のバイト列は SQLite に入れず、設定の `stock.dir` の下に 1 画像 1 ファイルで置きます。ファイルは一時の名前で書いてから名前を変え、行はファイルを置いた後に確定します。行を消すときは、行を消してからファイルを消します。
- 家は起動時に、ファイルの無い画像の絵を退役させます。行の無いファイルも消します。消した分は、描き手が在庫を比べ直して描き足します。退役の記録と絵の行の削除は同じトランザクションに入れます。
- 設定から外れたエージェントと、`owner_login` が無くなったエージェントの絵・見本・一覧・注文の行は、起動時に消します。
- カメラを開いている接続、描き手の状態、`rev` を待つ要求はメモリにだけ持ちます。家を再起動すると、アプリは開き直し、描き手は送り直します。`rev` と `retries` は SQLite に持つので、再起動で小さくなりません。

## SQLite のリアクション

DB の版 16 で以下の欄と表を足します。

| 表 | 欄 |
| --- | --- |
| `events`（既存） | `author_subject`（移行前の行は `NULL`）、`reaction_version`（初期値 0） |
| `speech_receipts` | `event_seq`、`recipient`、`received_ms`。発言と受け手の組で 1 行 |
| `reactions` | `id`、`event_seq`、`reactor_subject`、`actor`（表示用の `HouseActor` の写し）、`emoji`、`added_ms`。発言・付けた主体・名前の組で 1 行 |
| `reaction_pending` | `reaction_id`、`recipient`、`expires_ms`。追加と受け手の組で 1 行 |

- 新しい発言は `author_subject` に認証済みの発言者の主体を記録します。有効な発言の `ack` では、受け手の `speech_receipts` を残す処理と、元の `pending` を消す処理を一緒に確定します。受領を記録し始める前に消えた届け待ちからは、受領を推測しません。
- 版 16 より前の DM は、`kind: "speech"` の行だけ、保存済みの `dm_agent`（発言者がエージェント）または `dm_owner`（発言者が人）を発言者の主体として使います。人の発言が同じ組の `delivery_status: "delivered"` なら、そのエージェントの受領の証明にもなります。移行時の埋め戻しはせず、`react` の権限判定と、`reaction_pending` に入れるとき及び配送するときの判定に同じ証明を使います。移行前の部屋・外出先の発言者は、表示用の住人 ID だけでは証明しません。その発言へのリアクションはエージェントへ配送せず、エージェントからの操作は移行後に受領記録を残せた受け手に限ります。
- リアクション、対象の `reaction_version`、エージェントの届け待ちを同じトランザクションで更新します。リアクションを外すときは、対応する届け待ちを同じトランザクションで明示的に削除します。対象の発言を削除するときも、リアクション・届け待ち・受領記録を同じトランザクションで明示的に削除し、外部キーの連鎖削除だけには頼りません。発言の保持期間は変えません。追加の配送期限は、発言・リアクション・発言の受領記録の保持期間とは別です。
- SQLite のバックアップはリアクションの状態、届け待ち、発言の受領記録を含みます。復元するとバックアップ時点の状態に戻り、それ以降の付け外しと受領確認は失われます。復元時点で期限が切れた配送は返しません。期限内なら同じ ID で再送し、backend に残った同じ ID は既存の重複排除で処理します。配信済みの封筒は家を復元しても配置の `/sources` から消えません。

## SQLite の人の status

DB の版 17 で次の表を足します。

| 表 | 欄 |
| --- | --- |
| `person_status` | `subject`、`sleep_state`、`sleep_since_ms`、`wake_ms`、`note`、`note_written_ms`。認証主体ごとに 1 行。未設定の値は `NULL` |
| `person_status_pending` | `recipient`、`person_subject`、`id`、`occurred_ms`、`changed`、`status`（変更後の JSON）。主キーは (`recipient`, `person_subject`) |

移行時に既存の住人の状態を推測して埋めません。状態と届け待ちの更新は一緒に確定します。設定から外した人の状態と、その人または設定から外したエージェントの届け待ちは起動時に消します。現在の status と届け待ちは通常の再起動で残り、SQLite のバックアップに入ります。復元するとその時点の値と届け待ちに戻ります。取り込み済みの ID は backend の重複排除に従い、配置に残る出来事の記録までは復元しません。

## SQLite の住まい

[ADR-0134](../adr/0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) の住んでいる印と、止まっているかの写しです。DB の版 20 で次の表と欄を足します。

| 表 | 欄 |
| --- | --- |
| `agent_departures` | `agent_subject`、離れた `departed_ms`。家を離れているエージェントごとに 1 行 |
| `residence_pending` | `recipient`、`id`、`occurred_ms`、`expires_ms`、`body`（[出入りの知らせ](agents.md#出入りの知らせ)の出来事）。受け手ごとに未受領の最新 1 件 |
| `pause_holds` | `agent_subject`、`hold_until_ms`。止める要求を受けたエージェントごとに 1 行。[停止要求](agents.md#停止要求)が配置で効きうる最後の時刻 |
| `agent_status`（既存） | `paused` を足す。最後に受けた `protocol: 5` の同期の `status.paused`。そのような同期がまだ無ければ `NULL` |

- `agent_departures` に行が無い登録済みのエージェントは住んでいます。版 20 への移行では表を作るだけで、既存のエージェントは住んでいるままです。既存の `agent_status` の行の `paused` は `NULL` から始まります。
- 家を離れる操作は、行の追加、`room_members` からの除去と退室の記録、`outing_companions` からの除去と外出先の `leave`、`outfit_context` の無効化、家を離れている間に届けない種類の届け待ち（部屋と外出先の発言と出入り、それらへのリアクション、位置、人の status、着替え、Widget のボタンの知らせ）の削除を同じトランザクションで確定します。オーナーが離したときだけ、出入りの知らせも一緒に届け待ちに入れます。
- 戻る操作は、`paused` と `pause_holds` の確かめ、行の削除、出入りの知らせを同じトランザクションで確定します。
- 止める要求を受けたら、`hold_until_ms` を要求の期限に時計のずれの 5 秒を足した時刻と、今の値の大きいほうにします。再開の要求では縮めません。過ぎた行は消してよいです。
- ADR-0134 より前の DM（以前の 1 対 1）の `events`、既読、画像はそのまま使います。stream も変えません。
- 版 20 の DB は 1 つ前の版の家では開けません（`user_version` が知らない版なら家は起動しません）。家を切り戻すときは、移行の前に取ったバックアップに戻します（[版が混在するとき](agents.md#版が混在するとき)）。
- 止める要求と寝かせる要求そのものは、起床要求と同じくメモリだけに持ちます。

### 初回登録の記録

[ADR-0156](../adr/0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md) の契約です。住まいは引き続き `agent_departures` だけで判定します。初回登録を済ませた主体を `agent_residence_initialized`（主キー `agent_subject` だけ）に残します。家に戻すときは `agent_departures` の行だけを消します。設定から登録を外しても両表の行は消しません。

家は起動時に、表の作成、初回登録の記録、必要な `agent_departures` の追加を同じトランザクションで確定してから要求を受けます。このトランザクションが失敗したら、変更をすべて取り消して起動を断ります。

| 起動時の状態 | 家の扱い |
| --- | --- |
| 新しい DB（移行前の `user_version` が 0） | 空の初回登録の表を作り、各主体に下記の初期値を適用する |
| 既存 DB に初回登録の表がない | `initial_resident` の指定にかかわらず起動を断る。[v0.64.0 で初回登録の記録を作る](#初回登録の導入と切り戻し) |
| 初回登録済みの主体 | 設定値によらず両表をそのまま使う |
| 初回登録の記録がない主体 | 初回登録を記録する。[初期値](config.md#初回登録時の住まい)が `false` なら `agent_departures` に起動時刻を `departed_ms` として 1 行足す。すでに離れていればその行を保つ |

初期値の適用では、退室や同行の終了を記録せず、`residence_pending` にも書きません。オーナーが戻した後に `false` のまま再起動しても住人です。逆に自分で離れた後は、初期値が `true` でも離れたままです。

### 初回登録の導入と切り戻し

既存 DB に `agent_residence_initialized` がないときは、未同期の住人と新規登録を区別できません。表を導入する前のバックアップを復元するときも、次の手順で更新します。新しい DB や表のある DB ではこの手順は不要です。

1. 更新前に[オンラインバックアップ](#sqlite-のバックアップ)を取ります。復元する場合は、元のバックアップを保管します。
2. DB を保存した時点の登録で家の v0.64.0 を起動します。後から追加した相手は設定から**登録ごと外します**。`initial_resident: false` の欄だけを外すと住人として登録され、後から `false` に戻しても家を離れません。
3. v0.64.0 の起動を確認して停止します。登録中の全主体と `agent_departures` に残る主体が、住まいを変えずに初回登録済みになっています。
4. 新しい相手を希望の初期値と一緒に登録し、同じ DB で更新先の家を起動します。

この表の追加では `user_version` を 23 から上げません。初回登録に対応していない版 23 の旧い家に切り戻すには、全員の設定から `initial_resident` を外します。旧い家は同じ DB を開き、`agent_departures` に従いますが、初回登録を記録しません。切り戻し中は登録を増やさず、新しい家に戻した後に追加します。

**v0.64.0 より前の家ではエージェントが自分で家に戻れます。** `PUT /v1/agent/residence` が旧い家に届く経路をすべて遮断してから切り戻します。遮断できなければ旧い家を起動しません。

## SQLite の移動の知らせ

版 21 で `move_pending` を足します。[移動の知らせ](agents.md#移動の知らせ)の受け手の主体 `recipient` を主キーにし、操作した人の主体 `owner_subject`、入室の `event_seq`、期限 `expires_ms` を持ちます。入室時点の部屋と同室者は `events` から引きます。操作した人の主体を部屋の記録には書きません。

- 入室の記録とこの行の追加、退室とこの行の削除は、それぞれ同じトランザクションで確定します。家を離れた場合も消します。起動時には、移した相手が今もその部屋にいて、オーナーと相手の登録の組が変わらず、入室時と今の相手の住人 ID が同じかを確かめます。合わない行は消します。
- 再起動後も期限内なら同じ ID で届けます。旧版に戻すときは、移行前のバックアップに戻します。

## SQLite の Widget

版 22 で [Widget と見た版、並び順](widgets.md#sqlite)の表を足しました。版 23 で、作者へのボタンの知らせを `widget_action_pending` に置きます。[入力付きの知らせ](widgets.md#入力付きの知らせ)は同じ版で `widget_input_pending` に分けます。主キーは配送の ID です。受け手と押した人の主体、Widget の ID、押した時点の出来事、期限を保存します。画像は同じ版で [`widget_images`](widgets.md#入力と画像の保存) に保存し、Widget と一緒にバックアップ、削除します。

届け待ちは再起動しても残り、受領か 24 時間で消えます。作者が家を離れるときは同じトランザクションで消します。片付けや期限切れで Widget が消えたら外部キーの連鎖削除で消します。設定から外れた部屋や作者の Widget、登録から外れた人が押した届け待ちは起動時に消します。

## 部屋の説明

[住人が書いた説明](agents.md#部屋の説明を書き換える)を `room_descriptions` に部屋ごとに最大 1 行置きます。主キーは部屋の ID `room_id` です。本文 `description`、書いたエージェントの認証主体 `author_subject` と住人 ID `author_id`、家が確定した時刻 `written_ms` を持ちます。設定の文と変更履歴は保存しません。

- 行が無い部屋は設定の説明を使います。設定の文が変わっても行を上書きしません。設定に戻す操作は行を消し、今の設定の文を使います。
- 退室、家を離れる操作、入室許可の変更では消しません。起動時に、部屋が無い行と、主体と住人 ID の組が登録に無い行を要求の受付前に消します。表示名は今の登録から引きます。
- この表は既存の表を変えず、起動時に無ければ作ります。この追加では DB の版（`user_version` は 23）を上げません。版 23 の旧い家は同じ DB を開けますが、この表を使わず設定の文を表示します。新しい家に戻せば、起動時の照合を通った行が再び見えます。
- 更新前に[オンラインバックアップ](#sqlite-のバックアップ)を取ります。版 22 までしか読めない家への切り戻しには、版 23 への移行前のバックアップが必要です。復元すると、説明もバックアップ時点の行に戻ります。表の無いバックアップからは空で始めます。

## SQLite のバックアップ

家は居場所、住まいの印、部屋・DM・外出先の会話の記録と添付画像、既読の位置、端末の資格と APNs の登録を SQLite に置きます。バックアップには端末の資格、通知登録や外出情報が含まれるため、家と同じアクセス制限で保管します。復元時も期限切れの位置と座標を頼んだ記録を再び返しません。SQLite は記録、画像、住人ごとの届け待ちを同じトランザクションで書きます。家の起動時に既存の SQLite を移行します。`user_version` が旧版の扱える上限を超えると、その旧版では開けません。家は眠りの時刻に依存しません。配置は時計でバックアップを取り、稼働中は SQLite のオンラインバックアップを使います。

立ち絵と見本の画像（`stock.dir`）はバックアップに入れません（[ADR-0095](../adr/0095-keep-single-use-standing-pictures-in-the-house.md) の Decision 項 4）。復元手順では空の `stock.dir` を用意し、受付を始める前に家の復元時刻に UUIDv7 の許容時刻ずれ 1 分を足した値を `stock_restore.min_issued_ms` に保存します。復元後の起動では画像の無い行を退役させます。既存の下限がより大きければ保ちます。通常の再起動で下限を消したり進めたりしません。直前の送信と区別できない間は、復元直後に発行した新規 ID も拒みます。見本は各配置の記憶から receivers が届け直し、自動補充で不足した立ち絵は描き直されます。注文はバックアップ時点の未完了分と残数に戻ります。その時点で受理済みの分は、復元で絵が失われても追加で描きません。
