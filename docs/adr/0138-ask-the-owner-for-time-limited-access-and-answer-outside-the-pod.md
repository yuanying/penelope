# 0138. 期限付きの許可は住人が backend に申請し、オーナーはコンソールで見て手元の道具で答える

- Date: 2026-12-23
- Status: Accepted（Decision 項 3 の一部を [ADR-0141](0141-show-time-limited-access-requests-at-the-house-desk.md) で、項 4・5 の一部を [ADR-0142](0142-request-time-limited-kubectl-access-without-returning-the-token.md) で置き換え）

## Context

オーナーは、クラスタを保守する住人に、許したときだけ、期限付きでノードへの ssh と sudo を渡したい。ふだんは持たせない。誰にどのノードをどう渡し、どう取り消すかは、配置のリポジトリの ADR-0011（非公開）が決めた。そこでは、オーナーが自分の端末で ssh の証明書に署名する。署名の鍵は、住人の動く機械に置かない。

penelope には、住人がオーナーに頼み、答えを受け取る口が無い。いまある承認の仕組みは、どれもこの用途に合わない。

- 家の窓口（[ADR-0133](0133-answer-resident-approvals-at-one-house-desk.md)）は、家と、家が乗る元のクラスタに依る。許可が最も要るのは、元のクラスタが壊れたときである。
- Sentinel の承認（[ADR-0005](0005-approvals-held-by-the-sentinel-answered-in-the-web-ui.md)、未実装）は、外向きの通信を通すかを決めるもので、期限付きの資格を渡す道ではない。
- オーナーのコンソール（[ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)）は元のクラスタが無くても使えるが、住人と同じ機械で動く。渡す許可がその機械の root を含めば、住人はコンソールの表示も、そこで打たれた答えも作り替えられる。

証明書を使うには、秘密鍵が sandbox に要る。ssh の中身は Sentinel に見えず、サロゲートの差し替えが使えないためである。[ADR-0004](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md) は sandbox に本物の鍵を置かないと決めており、[ADR-0021](0021-her-own-ssh-key-in-home-for-the-vms-she-makes.md) の例外は、住人が自分で作った VM に入る鍵に限られる。

ここで使う言葉は次のとおりである。

- **申請**: 住人が期限付きの許可を求める 1 件の頼み。
- **応答**: オーナーが申請に返す 1 件の答え。許すか断る。
- **手元の道具**: オーナーの端末で動き、応答を作る道具。penelope の外にある。

## Decision

適用範囲は、オーナーが penelope の外で作る期限付きの資格を、住人が求めて受け取る道である。家の道具の承認と、Sentinel の承認は変えない。

### 1. 申請は backend が持ち、答えは Pod の外で作る

- 住人は、sandbox のコマンドから、ほかの要求と同じ口で backend に申請する。住人は自分の申請を読み、取り下げられる。応答する口は sandbox に見せない。
- 申請した住人の名前は、配置の設定から backend が付ける。sandbox の名乗りは使わない。
- backend は申請と応答を永続に持つ。応答、取り下げ、期限切れのうち、先に確定した 1 つだけが効く。応答の無い申請は期限で終わる。同時に待たせられる申請の数に上限を置く。
- penelope は許可を作らず、許すかも決めない。対象の一覧も、信用する署名者も持たない。

### 2. オーナーは手元の道具で答え、backend とは `penelope-access` でつなぐ

- backend の image に、申請の一覧、1 件の表示、応答の受け取りだけをするコマンド `penelope-access` を入れる。手元の道具が `kubectl exec` で動かす。この道は、家、元のクラスタ、外のサービスに依らない。
- オーナーであることは、コンソールと同じく、backend のコンテナで `exec` できることで確かめる（ADR-0137 の Decision 項 5（コンソールは backend のコンテナの中で動き、backend とは sandbox から届かない Unix socket でつなぐ））。
- 待ち受けは増やさない。コンソールの socket を使う。そのため、この機能はコンソールを有効にした配置でだけ使える。
- 同じ応答をもう一度受けたら成功とし、違う応答は断る。途中で切れた送り手が、届いたかを照合できるようにするためである。

### 3. コンソールは申請を見せるだけで、答えられない

- コンソールに申請の一覧と中身を出す。住人の説明は、確かめていないものとして分けて見せる。
- コンソールに答える操作を置かない。渡す許可に、コンソールが動く機械の root が含まれうるためである。表示が食い違えば、手元の道具の画面を正とする。
- 一覧の形は、判断を求める側（出どころ）と許可の種類に依らないものにする。後で Sentinel の承認を同じ一覧に並べられるようにする。1 件ごとに、どこで答えるかを持たせる。
- 家の窓口には載せない。家が使えないときに使うものであり、家を乗っ取った者が見せ方や答えを偽れるためである（ADR-0133 の Decision 項 1（問いを家に集め、答えは会話に通さない）の、出どころによらず家の窓口で答える点を、期限付きの許可に限って置き換える）。答えを会話に通さないことは変えない。

### 4. 応答は出来事で届け、使うものは書き換えられない場所に置く

- backend は、応答と期限切れを、backend の中の受信元の出来事として住人に渡す。すぐ渡し、中身をターンに載せる。待ち行列とターンの処理に、受信元の名前の分岐は足さない（[ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) の Decision 項 4（待ち行列とターンの処理は、受信元の名前を知らない））。
- 応答のうち住人が使うもの（証明書、宛先、ホスト鍵）は、出来事の添付として `/sources` に置く。sandbox からは読めるだけなので、sandbox の中のプロセスは別の宛先やホスト鍵にすり替えられない。
- 寝ている間の応答は受け、出来事は起きたときに渡す。許可の期限はその間も進む。
- 止まっている間は、申請も応答も断る。止めた住人に、裏で動くプロセスを通して許可が渡らないようにするためである。申請は残り、再開すれば答えられる。

### 5. 許可は種類で分け、応答に秘密を入れない

- 申請と応答は種類を持ち、共通の欄と種類ごとの欄に分ける。最初の種類は `ssh` だけである。知らない種類は断る。
- 応答に秘密を入れない。backend が保存し、住人の読める場所に残すためである。秘密を渡す種類は、渡す道を自分の ADR で決める。
- 種類ごとに、何が許可を守るかを決める。`ssh` では、対象のノードが証明書を自分で確かめる。penelope の中で応答を偽っても、オーナーの署名が無ければノードには入れない。

### 6. `ssh` の使い捨ての秘密鍵は sandbox に置く

- 住人のコマンドは、申請ごとに新しい鍵を sandbox の中で作り、公開鍵だけを送る。同じ鍵の 2 度目の申請は断る。
- 秘密鍵は、sandbox だけに見せるメモリの上の置き場に置く。HOME、記憶、backup に写る場所、ノードのディスクには置かない。置き場がメモリの上に無ければ、鍵を作らずに断る。
- これは ADR-0004 の Decision「鍵は Sentinel が持つ」の、sandbox に本物の鍵を置かないという決まりの例外である。ADR-0021 の例外とは次の点が違う。

| | ADR-0021 の鍵 | 本 ADR の鍵 |
| --- | --- | --- |
| 入れる先 | 住人が自分で作った VM だけ | オーナーのノード |
| 鍵だけで入れるか | 入れる | 入れない。オーナーが署名した証明書が要る |
| 使える間 | 住人が作り直すまで | 証明書の期限まで。申請ごとに替わる |
| 置き場 | 永続する HOME | メモリの上。Pod とともに消える |

- 入れる先はオーナーのノードなので、漏れたときの害は ADR-0021 の鍵より大きい。それでも受け入れるのは、許している間の住人はもともとそのノードを操作でき、鍵を sandbox の外に置いても、乗っ取られた住人がその間にできることは減らないためである。鍵を外に置いて減るのは、写された鍵を別の場所で使われる害である。それは、期限、証明書の送信元の制限、申請ごとの使い捨てで抑える。
- この例外は、sandbox の外で鍵を持ち、許した宛先にだけ署名する仕組みを作るまで続く。作る ADR がこの例外を閉じる。
- ADR-0021 の例外は閉じない。そこで言う短い期限の証明書の仕組みは、鍵を sandbox の外で持つものである。本 ADR の証明書はオーナーが 1 件ずつ手で出すもので、VM の作り直しには使えない。

### 7. 配置ごとに有効にする

- 既定は無効である。無効な配置では、申請も応答も受けず、コンソールにも出さない。
- 使い方は image の skill とコネクタの文書で伝える。無効な配置の住人には見せない。システムプロンプトは変えない。

### 守る対象と、失敗したときの倒し方

- 守る対象は、オーナーのノードに入れる資格と、許すかを決めるのがオーナーだけであることである。
- 許す範囲は、住人が申請、読み取り、取り下げをすること、backend のコンテナで `exec` できる者が応答することである。住人の身元に、自分の backend への `exec` を許してはならない。許すと、応答を偽って偽のホスト鍵を自分の `/sources` に置ける。`ssh` では、それでもノードには入れない。
- 申請や応答の形が違う、知らない欄や種類がある、鍵が合わない、期限が過ぎている、のどれでも受けず、状態を変えない。
- 応答と出来事を合わせて保存できなければ、応答を受けたことにしない。手元の道具は同じ応答を送り直せる。
- 有効にする設定が半端なら、backend は起動しない。

### 本 ADR で決定しないこと

- 申請と応答の欄、上限、口、終了コード、置き場の名前、コンソールの操作（委譲先: [期限付きの許可の仕様](../access.md)）
- 誰にどの対象を渡すか、署名の鍵、証明書の中身、対象のノードの設定、取り消し、知らせ（委譲先: 配置のリポジトリの ADR-0011 と、手元の道具のリポジトリ）
- `ssh` のほかの種類と、その守り方（委譲先: 種類ごとの新しい ADR）
- Sentinel の承認をコンソールに出すことと、そこで答えられるようにすること（委譲先: Sentinel の承認を実装するときの ADR。いまの決まりは ADR-0005 と ADR-0133）
- 新しい申請をオーナーの端末に知らせること（委譲先: 必要になったときの新しい ADR。それまでは住人が、自分の使える道で伝える）

## Consequences

良くなること。

- 家も元のクラスタも使えないときに、住人が許可を求め、オーナーが答え、住人が受け取れる。
- 住人の機械の root を渡した後も、次の許可を決めるのは、その機械の外にあるオーナーの端末である。
- 新しいコンテナ、ポート、常に置いておく鍵は増えない。種類を足しても、口とコンソールは変わらない。
- 住人は、証明書やホスト鍵を自分で組み立てずに、1 つの設定ファイルで接続できる。

悪くなること、受け入れること。

- オーナーは、コンソールで見た後に、手元の道具でもう一度中身を確かめて答える。二度手間だが、コンソールだけを信じて答える道を作らない。
- sandbox に、オーナーのノードに入れる秘密鍵が、許可の間だけ置かれる。同じ sandbox のサブエージェントや裏の仕事からも読める。
- Pod を作り直すと秘密鍵が消え、期限の残った許可も使えなくなる。住人は申請し直し、オーナーはもう一度答える。
- 寝ている間に許すと、起きるまでに期限が減るか、切れる。急ぐときは、オーナーがコンソールから起こす。
- 応答を渡す前に住人を止めると、再開しても出来事は届かない。住人が自分で申請を読み直すまで、答えに気づかない。
- オーナーが許可を取り消しても、backend とコンソールには分からない。「渡した」ことしか示せない。
- 対象の名前、住所、ホスト鍵が SQLite と `/sources` に残り、backup にも写る。秘密ではないが、配置の中の情報である。
- SQLite の版が 1 つ上がる。旧い版の backend に戻すには、上げる前の backup が要る。

## Alternatives Considered

- **コンソールで答える**: 手は減るが、渡した root で画面を書き換えられる。次の許可の答えも盗める。
- **家の窓口で答える**: 見る場所が 1 つで済むが、元のクラスタが壊れたときに使えず、家を乗っ取った者が答えを偽れる。
- **`penelope-access` が SQLite を直に読み書きする**: socket は要らないが、書き手が 2 つになり、出来事を入れて runner を起こす処理が二重になる。
- **本体の道具にする**: 鍵を作って置く仕事が runner に入る。ssh はどのみちシェルから使う。
- **証明書を HOME やメモリの置き場に書いて渡す**: 秘密鍵の隣に置けるが、sandbox の中のどのプロセスも宛先とホスト鍵を書き換えられる。
- **秘密鍵を HOME に置く（ADR-0021 と同じ）**: Pod を作り直しても使えるが、backup に写り、期限の後も残る。
- **別のコンテナの ssh-agent に鍵を置く**: 鍵を写されずに済むが、コンテナと socket が増える。許している間に乗っ取られた住人ができることは変わらない。

## Related ADRs

- Superseded by（一部）: [ADR-0142 kubectl の期限付きの権限も住人が申請し、token は応答と別に Sentinel に渡す](0142-request-time-limited-kubectl-access-without-returning-the-token.md)（Decision 項 4（応答は出来事で届け、使うものは書き換えられない場所に置く）の添付を `ssh` に限り、項 5（許可は種類で分け、応答に秘密を入れない）の種類に `kube` を足す）。
- Superseded by（一部）: [ADR-0141 期限付きの許可の申請は家の窓口でも見せて知らせ、答えは手元の道具に限る](0141-show-time-limited-access-requests-at-the-house-desk.md)（Decision 項 3（コンソールは申請を見せるだけで、答えられない）の、家の窓口には載せない点。端末にも知らせる。答える場所は変えない）。
- Supersedes（一部）: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)（Decision「鍵は Sentinel が持つ」の、sandbox に本物の鍵を置かない点を、期限付きの許可の `ssh` の使い捨ての鍵に限り）
- Supersedes（一部）: [ADR-0133 住人の操作の承認は、オーナーが家の一つの窓口で答える](0133-answer-resident-approvals-at-one-house-desk.md)（Decision 項 1（問いを家に集め、答えは会話に通さない）の、出どころによらず家の窓口で答える点を、期限付きの許可に限り）
- Related: [ADR-0005 承認待ちは Sentinel が持ち、オーナーは Web UI で答える](0005-approvals-held-by-the-sentinel-answered-in-the-web-ui.md)（変えない。コンソールの一覧の形だけを、後で共通にできるようにする）
- Related: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md)（応答は backend の中の受信元の出来事で、使うものは添付にする）
- Related: [ADR-0014 sandbox の loopback は sandbox に任せ、Pod の中の口は Unix socket だけで待ち受ける](0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)（応答の口は、sandbox に mount しない socket にだけ置く）
- Related: [ADR-0020 コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す](0020-connectors-with-a-usage-document-listed-in-the-prompt.md)・[ADR-0042 配置が一覧に載せる image の skill を選ぶ](0042-select-image-skills-per-deployment.md)（有効な配置の住人にだけ使い方を見せる）
- Related: [ADR-0021 自分で作った VM への ssh の鍵は、エージェントが自分で HOME に作る](0021-her-own-ssh-key-in-home-for-the-vms-she-makes.md)（変えない。例外の違いは項 6）
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)（寝ている間の応答は取っておく）
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（backend は家を知らないまま）
- Related: [ADR-0134 オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)（止まっている間は申請も応答も断る）
- Related: [ADR-0136 住人を元のクラスタの外の Kubernetes に置き、身元は元のクラスタの ServiceAccount の token をファイルで渡す](0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md)（最初に使う住人の置き場所）
- Related: [ADR-0137 オーナーは backend のコンテナのコンソールから本体のセッションに直接話しかけ、ターンを書きかけから見る](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)（同じ socket とオーナーの確かめ方を使い、画面に申請の一覧を足す）
- Related（このリポジトリの外、非公開）: 配置のリポジトリの ADR-0011（ノードへの許可の渡し方と、応答の契約）

## References

いずれも 2026-12-23 確認。

- [`packages/backend/src/queue.ts`](../../packages/backend/src/queue.ts) の `Queue.accept`: 出来事の行、添付、`/sources` の行を 1 つの transaction で書き、backend の中の受信元も同じ処理を通る
- [`packages/backend/src/console-api.ts`](../../packages/backend/src/console-api.ts) の `consoleHandler` と [`packages/backend/src/http.ts`](../../packages/backend/src/http.ts) の `listenUnix`: コンソールの口と、持ち主だけが使える socket
- [`packages/backend/src/db.ts`](../../packages/backend/src/db.ts) の `MIGRATIONS` と `migrate`: migration は足すだけで、backend より新しい版のファイルは開かない
- [`deploy/kubernetes/base/statefulset.yaml`](../../deploy/kubernetes/base/statefulset.yaml) と [`deploy/kubernetes/components/backup/archive.sh`](../../deploy/kubernetes/components/backup/archive.sh): sandbox の HOME は永続の場所にあり、backup に写る。`/sources` は sandbox に読み取り専用で mount する
- [Sentinel の設定と記録の仕様](../sentinel-config.md#開くか素通しか) の「開くか、素通しか」: ssh のように相手から先に話す通信は、読まずに素通しする
- Kubernetes「Swap memory management」の「Memory-backed volumes」（https://kubernetes.io/docs/concepts/cluster-administration/swap-memory-management/ ）: `medium: Memory` の emptyDir は tmpfs で、カーネルが `noswap` に対応しなければ swap に出うる
- kubectl v1.33.0 の `cmd/util/helpers.go` の `checkErr`（https://github.com/kubernetes/kubernetes/blob/v1.33.0/staging/src/k8s.io/kubectl/pkg/cmd/util/helpers.go ）: 動かした命令の終了コードをそのまま返し、ほかの失敗は 1 にする
- OpenSSH 9.6p1 を手元の localhost で動かした試験: 別の場所に置いた証明書・`known_hosts`・秘密鍵を指す設定を `ssh -F` に渡すと、P-256 の CA が署名した Ed25519 の証明書で入れた。ホスト鍵が違うと断られた
- オーナーの決定の記録（非公開）: コンソールで見て手元の端末で答えること、家とは別に答えられること、最初の種類は ssh だけにすること
