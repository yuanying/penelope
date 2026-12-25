# 期限付きの許可の仕様

住人がオーナーに期限付きの許可を申請し、オーナーが手元の道具で答え、答えが住人に届くまでの、部品の間の約束を決める。
方針と理由は [ADR-0138](adr/0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md)、kubectl の権限については [ADR-0142](adr/0142-request-time-limited-kubectl-access-without-returning-the-token.md) にある。

型は `packages/contract` の `src/access.ts` に置く。例の名前、住所、鍵はすべて架空である。

ここで使う言葉は次のとおりである。

| 言葉 | 意味 |
| --- | --- |
| 申請 | 住人が出す 1 件の頼み |
| 応答 | オーナーが申請に返す 1 件の答え。許すか断る |
| 種類（`kind`） | 申請が何を頼むか。ノードへの `ssh`、kubectl の権限 `kube`（ADR-0142、未実装） |
| 手元の道具 | オーナーの端末で動き、応答を作る道具（[`penelope-grant`](https://github.com/yuanying/penelope-grant)）。penelope の外にある |

## 流れ

1. 住人が sandbox の CLI `access` で申請する。`ssh` では、CLI が使い捨ての鍵を作り、公開鍵だけを送る。
2. backend が申請を保存し、[コンソール](console.md)に出す。
3. オーナーが手元の道具を動かす。道具は `kubectl exec` で `penelope-access` を呼び、申請を取り寄せ、応答を返す。
4. backend が応答を確かめて保存し、出来事として住人に渡す。`ssh` では、証明書、ホスト鍵、ssh の設定を `/sources` に置く。
5. `ssh` なら、住人は `ssh -F <設定>` で接続する。`kube` なら、応答の context を `kubectl --context <名前>` で使う（ADR-0142、未実装）。

## 有効にする

配置ごとに有効にする。既定は無効である。[Kubernetes の見本](../deploy/kubernetes/README.md#期限付きの許可任意)には、有効にする component がある。

| 触るところ | 中身 |
| --- | --- |
| backend の `PENELOPE_ACCESS_AGENT` | 申請に載せる住人の名前。`[a-z0-9-]` の 1〜63 文字。あれば有効、無ければ無効である。表示用の `PENELOPE_AGENT_NAME` や、住人が書き換えられる記憶の中の名前は使わない |
| backend の `PENELOPE_CONSOLE_SOCKET` | [コンソール](console.md#有効にする)の口。申請を見せる場所と、`penelope-access` がつなぐ口を兼ねる |
| sandbox の `/run/penelope/access` | `ssh` の秘密鍵の置き場。sandbox だけに mount する、`medium: Memory` の emptyDir（[秘密鍵の置き場](#秘密鍵の置き場)） |
| コネクタの文書 | 対象の名前、頼み方の決まり。image の skill `access` を指す |
| 配置の RBAC | backend のコンテナで `exec` できるのをオーナーだけにする。住人自身の身元にも許さない |

- `PENELOPE_ACCESS_AGENT` の形が違うか、`PENELOPE_CONSOLE_SOCKET` が無いまま指定されていれば、backend は起動しない。
- 無効な配置では、sandbox 向けの口もコンソールの socket の口も `503`（`not-enabled`）を返す。CLI はどちらもそのことを示して、終了コード 1 で終わる。
- image の skill `access` は、`house` と同じく `disable-model-invocation: true` を付け、既定の一覧に出さない（[pod.md の「volume」](pod.md#volume)）。システムプロンプトは変えない。
- 受信元の名前 `access` は backend が持つ。receivers の受信元にこの名前を付けていた配置は、上げる前に別の名前に変える。

### `kube` を使う配置（ADR-0142、未実装）

署名に使うすべての端末で `penelope-grant` を先に更新し、その後に `kube` の申請を受ける backend に上げる。`ssh` しか知らない版の `penelope-grant` は、一覧に `kube` が 1 件でもあれば `list` 全体を断る。

配置は住人の kubeconfig に権限ごとの context を用意し、コネクタの文書に権限の名前と使い方を書く。sandbox にはサロゲートだけを置く。受け取り用の Secret は [Sentinel](sentinel-config.md#鍵の差し替え) にだけ mount する。`kube` に `/run/penelope/access` は要らない。

## 申請

種類によらない共通の欄と、`kind` と同じ名前の下に置く種類ごとの欄に分ける。

```json
{
  "version": 1,
  "id": "20260102-7f3a9c",
  "kind": "ssh",
  "agent": "iris",
  "status": "pending",
  "created_at": "2026-01-02T06:00:00Z",
  "expires_at": "2026-01-03T06:00:00Z",
  "duration_minutes": 120,
  "reason": "The container runtime does not start. Restore its config. Stop if the node is not ready in 5 minutes.",
  "plan": null,
  "review": "none",
  "ssh": {
    "targets": ["node-a"],
    "public_key": "ssh-ed25519 AAAA..."
  }
}
```

| 共通の欄 | 決まり | 誰が決めるか |
| --- | --- | --- |
| `version` | `1` | backend |
| `id` | `[a-z0-9-]`、40 文字まで。作った日（UTC）と乱数からなり、使い回さない | backend |
| `kind` | 種類ごとの欄の名前。知らない種類は断る | sandbox |
| `agent` | `PENELOPE_ACCESS_AGENT` の値。作った時点のものを残す | backend |
| `status` | 下の「[状態](#状態)」 | backend |
| `created_at`・`expires_at` | 作った時刻と、申請そのものの期限（24 時間後）。RFC 3339 の UTC、秒まで | backend |
| `duration_minutes` | 許してほしい長さ。10〜480 の整数。オーナーは短くできる | sandbox |
| `reason` | 空白だけでない、Unicode コードポイントで 2,000 文字まで。すること・止めどころ・戻し方。NUL は断る | sandbox |
| `plan` | 計画の `https` の URL（500 文字まで）か `null` | sandbox |
| `review` | ほかの住人のレビューを受けたかの**申告**。`done` か `none` | sandbox |
| `response` | 保存した[応答](#応答)。まだ無ければ省く | オーナー |

| `ssh` の欄 | 決まり |
| --- | --- |
| `targets` | 対象の名前。1〜8 個で、重ねない。1 つは `[a-z0-9-]` の 1〜63 文字。penelope は対象の一覧を持たず、名前を運ぶだけである |
| `public_key` | `ssh-ed25519` の公開鍵 1 行。注釈と options を付けない。それまでのどの申請とも同じ鍵は断る |

| `kube` の欄（ADR-0142、未実装） | 決まり |
| --- | --- |
| `permission` | 権限の名前を 1 つ。`[a-z0-9-]` の 1〜40 文字で、先頭は英小文字か数字。backend は権限の一覧を持たず、名前だけを運ぶ |

- 知らない欄のある申請は断る。
- 同時に `pending` にできるのは種類を合わせて 5 件までである。
- `kube` は同じ権限の申請が `pending` でも、別の ID で受ける。二人の住人が同じ権限を求めたときも、手元の道具の一覧と家の窓口に両方が並ぶ。同じ権限を二人に同時に渡さないのはオーナーの運用の決まりである（ADR-0142、未実装）。
- `reason`・`plan`・`review` は住人の説明で、backend は中身を確かめない。

### 状態

| `status` | 意味 | 次の状態 |
| --- | --- | --- |
| `pending` | 応答を待っている | 下の 4 つのどれか 1 つ |
| `granted` | 許す応答を保存した | なし |
| `denied` | 断る応答を保存した | なし |
| `expired` | 応答の無いまま `expires_at` が来た | なし |
| `withdrawn` | 住人が取り下げた | なし |

- 応答、取り下げ、期限切れが重なったら、先に SQLite に確定したものだけが効く。
- `expires_at` を過ぎた `pending` は、読むときも応答を受けるときも `expired` として扱う。backend が止まっていて過ぎたときは、立ち上がったところで `expired` にする。
- `granted` は「応答を渡した」ことだけを表す。許可の期限が切れても、オーナーが許可を取り消しても、`granted` のままである。取り消しは backend を通らない。

## 応答

```json
{
  "version": 1,
  "id": "20260102-7f3a9c",
  "kind": "ssh",
  "decision": "granted",
  "valid_before": "2026-01-02T08:05:00Z",
  "rules": ["Tell me if you finish early."],
  "ssh": {
    "certificate": "ssh-ed25519-cert-v01@openssh.com AAAA...",
    "hosts": [
      {
        "name": "node-a",
        "address": "192.0.2.35",
        "port": 22,
        "user": "iris",
        "host_keys": ["ssh-ed25519 AAAA..."]
      }
    ]
  }
}
```

断るときは、種類によらず `{"version":1,"id":"…","kind":"…","decision":"denied","reason":"…"}` だけを送る。

| 欄 | 決まり |
| --- | --- |
| `valid_before` | 許可が切れる時刻（RFC 3339） |
| `rules` | 住人への決まり。1 件 500 文字まで、20 件まで。無ければ省ける |
| `reason` | 断る理由。2,000 文字まで |
| `ssh.certificate` | `ssh-ed25519` の証明書 1 行 |
| `ssh.hosts` | 1 件以上。`name` は申請の `targets` にあるもので、重ねない。`address` は IP アドレスで、名前は断る。`port` は 1〜65535、`user` は `[a-z_][a-z0-9_-]*` の 32 文字まで。`host_keys` は「種類と base64」だけの行を 1〜8 件 |

- **応答に秘密を入れない。** backend が保存し、`show` と sandbox 向けの口が返し、`/sources` に残るためである。知らない欄のある応答は、秘密が紛れないよう断る。
- 全体で 64 KiB までとする。

### `kube` を許す応答（ADR-0142、未実装）

```json
{
  "version": 1,
  "id": "20260102-3b8a1d",
  "kind": "kube",
  "decision": "granted",
  "valid_before": "2026-01-02T07:05:00Z",
  "kube": {"permission": "example-repair", "context": "demo-repair"}
}
```

`kube.permission` は申請と同じ名前、`kube.context` は住人の kubeconfig にある context の名前（空でない文字列）。`rules` は省ける。断る応答は `kind` を `kube` にするだけで、`kube` の欄は付けない。

オーナーは `ssh` と同じ `penelope-grant --agent <住人> grant <申請の ID>` で答える。手元の道具は申請なしで渡す `kube` と同じ確認画面で、ほかの住人の同じ権限の印も示し、権限名の入力を求める。許す長さは申請以下にする。

1. 発行役が申請の ID で発行の印を作り、印に結び付けた token を発行する。
2. 手元の道具は発行役から受け取った token を、署名した端末のメモリから受け取り用の Secret に書く。token も Secret の中身も応答、`/sources`、家には渡さない。
3. 手元の道具は印を読み直し、ID が申請と同じときだけ許す応答を送る。応答だけが失敗したら、すでに渡したことを示す。送り直すのは同じ応答だけで、再発行も Secret への書き直しもしない。

`granted` は Sentinel への反映を保証しない。token を読めなければ Sentinel がその要求を `503` で断る。token の有効性と操作の可否はクラスタの API server が確かめる。申請なしでオーナーが直接渡す `penelope-grant kube <権限> --to <住人> --for <時間>` は backend が止まっていても使える。

### 応答を受ける順

backend は次の順に確かめ、最初に外れたところで断る。断ったときは何も変えない。

| 順 | 確かめること | 外れたとき |
| --- | --- | --- |
| 1 | JSON と欄の形、`version`、`id` が呼び出しの `<id>` と同じこと | `400`（`invalid-response`） |
| 2 | 申請があること | `404`（`not-found`） |
| 3 | `kind` が申請と同じこと | `400`（`invalid-response`） |
| 4 | まだ応答が無いこと。保存した応答と同じ内容なら、ここで `200` と保存済みの申請を返す | 違う内容なら `409`（`closed`） |
| 5 | `expired` でも `withdrawn` でもないこと | `409`（`closed`） |
| 6 | 本体が[止まって](backend.md#停止)いないこと | `409`（`paused`） |
| 7 | 許すときは、`valid_before` が先であること。`ssh` では、証明書の鍵が申請の `public_key` と同じで、証明書の期限も先であること。`kube` では `permission` が申請と同じこと（ADR-0142、未実装） | `400`（`invalid-response`） |
| 8 | 状態、応答、出来事を 1 つの transaction で保存できること | `/sources` に書けなければ `503`（`sources-unavailable`） |

- 「同じ内容」は JSON の値として比べる。欄の順と空白は見ない。許可の期限が切れた後や止まっている間に送り直されても、4 で `200` になる。結果の分からなかった送り手が、これで照合できる。
- 証明書に署名した CA、principal、送り元の制限は確かめない。backend は信用する CA を知らない。対象のノードが、接続のたびに確かめる。

## `penelope-access`

backend の image に入る、オーナーの側の CLI である。`packages/console` に置く。手元の道具が次の形で呼ぶ。

```sh
kubectl exec -i <Pod> -c backend -- penelope-access <命令>
```

| 命令 | 標準入力 | 標準出力 |
| --- | --- | --- |
| `list` | — | `{"version":1,"requests":[申請, …]}`。`pending` のすべてと、それ以外の直近 20 件。`created_at` の新しい順 |
| `show <id>` | — | 申請 1 件 |
| `respond <id>` | 応答の JSON | 更新した申請 1 件 |

| 終了コード | 意味 | backend の応答 |
| --- | --- | --- |
| 0 | 成功。同じ応答の送り直しも含む | `200` |
| 2 | 形の誤り。命令や引数の誤りも含む | `400`、`413` |
| 3 | 該当なし | `404` |
| 4 | 状態の食い違い（答えた後、期限切れ、取り下げ） | `409`（`closed`） |
| 1 | それ以外。無効な配置、止まっている本体、backend につながらない、結果が分からない | `409`（`paused`）、`503`、ほか |

- 失敗の理由は標準エラーに 1 行で出す。標準出力には JSON だけを出し、失敗したときは何も出さない。`kubectl exec` も自分の行を標準エラーに足すので、呼び手は終了コードで見分ける。
- `kubectl exec` は、コンテナの中の命令の終了コードをそのまま返す。`kubectl` 自身の失敗は 1 になる。
- JSON の文字列の中の C0・C1 の制御文字と、文字の向きを変える文字（U+202A〜U+202E、U+2066〜U+2069）は `\u` で書く。端末で直に読んでも画面を崩さないためである。
- `respond` は、送った後に接続が切れたら終了コード 1 で終わり、自分では送り直さない。呼び手が同じ応答をもう一度送って照合する。
- `penelope-access` は認証をしない。backend のコンテナで `exec` できる者を、コンソールと同じくオーナーとみなす（[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) の Decision 項 5）。

### コンソールの socket の上の口

`penelope-access` は `PENELOPE_CONSOLE_SOCKET` の Unix socket で backend とつながる。新しい待ち受けは作らない。この socket は sandbox に mount しない。

| 口 | 成功 |
| --- | --- |
| `GET /v1/console/access/requests` | `200`、`list` の JSON |
| `GET /v1/console/access/requests/<id>` | `200`、申請 1 件 |
| `POST /v1/console/access/requests/<id>/response` | `200`、更新した申請 1 件。body は応答（`Content-Type: application/json`） |

## sandbox から申請する

### sandbox 向けの口

[ほかの口](sandbox-api.md#道と認証)と同じく Sentinel を通る。`agent` は `main` だけで、ほかは `400` で断る。申請の `agent`（住人の名前）とは別の欄である。**応答する口は無い。**

| 口 | body | 成功 |
| --- | --- | --- |
| `POST /v1/access/requests` | `{agent: "main", kind, duration_minutes, reason, plan, review}` と、`kind` と同じ名前の欄 1 つ（[申請](#申請)） | `201`、作った申請 |
| `GET /v1/access/requests?agent=main` | — | `200`、`penelope-access list` と同じ JSON |
| `GET /v1/access/requests/<id>?agent=main` | — | `200`、申請 1 件 |
| `POST /v1/access/requests/<id>/withdraw` | `{agent: "main"}` | `200`、取り下げた申請。すでに `withdrawn` でも同じ |

| 断る場合 | 応答 |
| --- | --- |
| 形が違う | `400`（`invalid-request`） |
| 知らない種類 | `400`（`unknown-kind`） |
| 申請が無い | `404`（`not-found`） |
| `ssh` で前の申請と同じ公開鍵 | `409`（`key-reused`） |
| `pending` がすでに 5 件ある | `409`（`too-many-pending`） |
| 応答の後か期限の後に取り下げた | `409`（`closed`） |
| 本体が[止まって](backend.md#停止)いる間に申請した。読むことと取り下げは受ける | `409`（`paused`） |

### CLI `access`

`packages/sandbox-tools` に置く。申請の作り方と秘密鍵の扱いは CLI が持ち、住人は秘密鍵に触れずに済む。

| 命令 | すること |
| --- | --- |
| `access request ssh --target <名前>... --minutes <分> --reason <文> [--plan <URL>] [--reviewed]` | 使い捨ての鍵を作り、申請する。申請の ID と期限を出す |
| `access request kube --permission <名前> --minutes <分> --reason <文> [--plan <URL>] [--reviewed]` | 共通の欄に `"kind": "kube", "kube": {"permission": "example-repair"}` のように権限を 1 つ添えて申請し、ID と期限を出す（ADR-0142、未実装） |
| `access list` | 申請の一覧。`ssh` は秘密鍵が残っているかも添える |
| `access show <id>` | 申請 1 件と応答。`ssh` の `granted` なら、使う `ssh -F` の行も出す |
| `access withdraw <id>` | 取り下げる。`ssh` なら秘密鍵を消す |

- 対象が複数あるときは `--target node-a --target node-b` のように `--target` を繰り返す。
- 本体への道具にはしない。鍵を作り、ファイルに置くのは sandbox の中の仕事で、ssh もシェルから使うためである。
- 応答は待たない。届いたら出来事になる。
- 自動では申請し直さない。`ssh` の申請の結果が分からなければ、同じ公開鍵の申請が一覧にあるかを見て答える。それも確かめられなければ、分からないことを示して終わる。
- `kube` は鍵を作らない。同じ権限の申請を見つけても今回の申請とは限らないため、結果が分からなければその旨を示して終わる。`list` と `show` には権限の名前を、`granted` の `show` には context も出す（ADR-0142、未実装）。

### 秘密鍵の置き場

- `ssh` の秘密鍵は `/run/penelope/access/<公開鍵の SHA-256 の 16 進>` に、mode `0600`、パスフレーズなしで置く。SHA-256 は OpenSSH の指紋と同じく、公開鍵の base64 を復号したバイト列から取る。場所は contract の `accessKeyPath` で決め、設定では変えない。backend が ssh の設定に書く場所と食い違わないようにするためである。
- この場所は、sandbox だけに mount する `medium: Memory` の emptyDir（`sizeLimit: 1Mi`）である。HOME、`/memory`、`/sources` の外なので、[backup](../deploy/kubernetes/README.md#backup) に写らない。中身はメモリだけにあり、Pod が無くなると消える。
- CLI は、この場所が tmpfs でなければ鍵を作らずに断る。mount を忘れて、コンテナの書き込み層（ノードのディスク）に鍵を残さないためである。
- swap のあるノードでは、kubelet が tmpfs を `noswap` で mount できることを配置が確かめる。古いカーネルでは、鍵が swap に出うる。
- 秘密鍵は、標準出力、申請、ログのどこにも出さない。
- CLI は動くたびに、要らなくなった鍵を消す。`denied`・`expired`・`withdrawn` の申請の鍵、許可の期限が過ぎた鍵、作ってから 32 時間（申請の期限の 24 時間と、許可の上限の 8 時間）が過ぎた鍵である。
- sandbox のコンテナが再起動しても鍵は残る。Pod を作り直すと消え、証明書だけが残っても使えない。住人は申請し直す。

## 応答が住人に届く

応答を保存するときと期限が切れたとき、backend は `source` が `access` の[出来事](events.md)を 1 件入れる。取り下げでは入れない。1 つの申請に多くても 1 件である。

| 封筒の欄 | 中身 |
| --- | --- |
| `id` | 申請の `id` |
| `occurred_at` | 応答を受けた時刻か、申請の `expires_at` |
| `summary` | `access request 20260102-7f3a9c (ssh): granted`。`denied`・`expired` も同じ形 |
| `delivery` | いつも `now`。`stream` と `answer_via` は無い |
| `payload` | `{request_id, kind, status}` と、`granted` なら `valid_before`・`rules`（省略時は `[]`）と種類ごとの欄、`denied` なら `reason` |

- 設定にかかわらず inline である。`console` と同じく、設定を読むときに inline の受信元の集合に入れる。待ち行列とターンの処理では名前を見ない。
- 取り込み口は、この名前の出来事を断る。sandbox の口からも作れない。

`kube` の `granted` では `payload` に `permission` と `context` を直接足す。添付はない。反映に数十秒から 1 分半ほどかかることを、出来事の `summary` の末尾に `This grant may take tens of seconds to take effect, sometimes around 90 seconds.` と添える。オーナーが書く `rules` には混ぜない（ADR-0142、未実装）。

`ssh` の `granted` では `payload` に `targets`（許された対象の名前の並び）を足し、[添付](events.md#sources)を 3 つ付ける。ターンの行の `attachments` に場所が出る。

| 添付 | 中身 |
| --- | --- |
| `/sources/access/files/<seq>-cert.pub` | 証明書 |
| `/sources/access/files/<seq>-known_hosts` | `hosts` のホスト鍵。住所とポートで引く |
| `/sources/access/files/<seq>-ssh_config` | 下の設定 |

```text
Host node-a
  HostName 192.0.2.35
  Port 22
  User iris
Host *
  IdentityFile /run/penelope/access/<公開鍵の SHA-256 の 16 進>
  CertificateFile /sources/access/files/42-cert.pub
  IdentitiesOnly yes
  IdentityAgent none
  UserKnownHostsFile /sources/access/files/42-known_hosts
  GlobalKnownHostsFile /dev/null
  StrictHostKeyChecking yes
  UpdateHostKeys no
```

- 住人は `ssh -F /sources/access/files/42-ssh_config node-a` で接続する。`scp` と `rsync` も同じ設定を使える。`-F` を付けると、HOME の `~/.ssh/config` は読まれない。
- `/sources` は sandbox からは読むだけである。住人、サブエージェント、sandbox のほかのプロセスは、証明書もホスト鍵も宛先も書き換えられない。
- 対象の名前は設定の中だけで住所に直り、DNS では引かない。
- 設定の中の `<seq>` の場所は、backend が出来事の `seq` を決めた後、同じ transaction の中で書く。

### 寝ている間と止まっている間

| 本体 | 申請 | 応答と期限切れ |
| --- | --- | --- |
| 寝つく間・寝ている間 | 受ける（裏の仕事などから） | 受けて保存する。出来事は、ほかの `now` と同じく起きたときに渡る。許可の期限は寝ている間も進む。急ぐときは、オーナーがコンソールの `/wake` で起こす |
| [止まっている](backend.md#停止)間 | 断る（`409`） | 応答は断る（`409`、終了コード 1）。申請は `pending` のまま残り、再開すれば答えられる。申請の期限は進み、切れたら `expired` にするが、出来事は入れない |

- 応答を受けた後、出来事が渡る前に本体を止めると、その出来事はほかの出来事と同じく閉じられ、再開しても渡らない。応答は申請に残るので、住人は `access list` と `access show` で読める。`/sources` の添付も残る。

## 保存

- 申請と応答は backend の SQLite に置く。backend は、保存を終えてから `201` や `200` を返す。再起動しても失わない。
- migration が 1 つ要る（[backend.md の「状態」](backend.md#状態)）。ほかの migration と同じく一方通行である。種類ごとの欄と応答は JSON の列に入れ、種類を足しても表を作り直さない。
- 行は消さない。ID と公開鍵の使い回しを断るために要る。
- ログには、申請の `id`、`kind`、新しい `status` だけを 1 行で書く。理由、公開鍵、応答の中身は書かない。
- 活動の記録に新しい行は足さない。出来事が、ほかと同じくターンのきっかけとして残る。

## コンソールでの見せ方

コンソールは申請を**見せるだけ**で、答える操作を持たない。申請が渡すものに、コンソールが動く機械の root が含まれうるためである。その root があれば、画面の表示も、そこで受ける答えも作り替えられる。食い違えば、手元の道具の画面を正とする。

backend は、種類ごとの形を次の共通の形に直してコンソールに渡す。コンソールは種類を知らずに描く。将来の Sentinel の承認（[ADR-0005](adr/0005-approvals-held-by-the-sentinel-answered-in-the-web-ui.md)、未実装）も、`origin` を足して同じ一覧に並べられる。

| `ConsoleApproval` の欄 | 中身 |
| --- | --- |
| `origin` | 判断を求める側。いまは `access` だけ |
| `id`・`status`・`requested_at`・`expires_at` | 申請のもの |
| `title` | 一覧の 1 行。`ssh: node-a（120 分）` |
| `fields` | `{label, value, claimed}` の並び。`claimed` が `true` のものは住人の説明で、確かめていない |
| `outcome` | 終わったものだけ。`{at, until?, reason?}`。`until` は許可の期限 |
| `answer` | 答える場所。いまは `elsewhere` だけで、このコンソールでは答えられないことを表す。コンソールは、知らない値も答えられないものとして扱う |

`ssh` の `fields` は、対象、長さ、鍵の指紋（SHA-256）と、住人の説明の理由、計画、レビューである。

`kube` の `title` は `kube: example-repair（60 分）`。`fields` は「権限」（`example-repair`）と「長さ」（`60 分`）が `claimed: false`、`ssh` と同じ「理由」「計画」「レビュー」が `claimed: true` である。家にもこの `title` と、`pending` の間だけ同じ `fields` を渡す。context は渡さない（ADR-0142、未実装）。

- `GET /v1/console/stream` の `snapshot` に `approvals`（`ConsoleApproval` の並びか、無効な配置では `null`）を足す。中身と順は `penelope-access list` と同じ。変わったら `approvals` を `{items}` で送り、コンソールは一覧ごと置き換える。
- 見出しに、`pending` の数を「承認待ち 2」と出す。0 なら出さない。
- `/approvals` で一覧を開く。1 件を選ぶと、`claimed` でない欄と「住人の説明（確かめていない）」を分けて示す。末尾に「ここでは答えられません。手元の penelope-grant で答えてください」と ID を出す。
- `granted` は「渡した許可の期限」を示し、取り消したかはここからは分からないことを添える。
- 文字は[ほかの画面](console.md#画面)と同じく無害化する。承認の一覧と詳細では、文字の向きを変える文字（U+202A〜U+202E、U+2066〜U+2069）も見える記号に置き換える。

## 家の窓口での見せ方

[家の承認の窓口](house/approvals.md#期限付きの許可)にも申請を出す（[ADR-0141](adr/0141-show-time-limited-access-requests-at-the-house-desk.md)）。家は写しを見せて知らせるだけで、申請や応答は家を経由しない。家や元のクラスタが使えないときも、コンソールと手元の道具は家への同期を待たない。

backend は[取り込み口の socket](events.md#receivers-のプラグイン用の口) の `GET /v1/access/approvals` に `200` と `{items}` を返す。無効な配置は `items: null`、有効で申請が無ければ `items: []` とする。読めなかった場合と区別する。

- 家にも写す配置では、`PENELOPE_ACCESS_AGENT` の先頭を英小文字か数字にする。backend が受け付ける名前でも `-` で始まると、[家は一覧ごと断る](house/agents.md#期限付きの許可の同期)。設定を直しても、以前の名前を持つ申請が一覧から外れるまでは同じである。
- `items` はコンソールと同じ順・範囲で、`pending` の全件（最大 5 件）と、終わったもののうち申請日時が新しい 20 件まで。期限を過ぎたものは `expired` として読む。読むだけで応答や出来事を作らない。
- 各行は上の `ConsoleApproval` に、申請を作った時点の `agent` を加える。今の設定や家の住人 ID では手元の道具の宛先が決まらないためである。`origin` は `access`、`answer` は `elsewhere` に限る。
- `pending` の間だけ `fields` を渡す。終わったものは `fields: []` とし、`outcome` に `at` を入れる。`granted` のときだけ `until` も入れる。断った理由は渡さない。対象と長さは `title` に残る。
- `requested_at`、`expires_at`、`outcome.at`、`outcome.until` はすべて RFC 3339 の UTC、秒まで（例 `2026-01-02T06:00:00Z`）にそろえる。`until` の元になる `valid_before` は時差や小数秒を含められるので、表示用の写しでだけ UTC に直し、秒未満を切り捨てる。
- 応答そのもの、公開鍵、証明書、ホスト鍵、接続先の住所、token は渡さない。理由や計画の URL にも秘密を書かない。コンソールの形式は変えない。種類を足すときも家へ渡せる表示用の欄だけを作る。

## 種類を足す

新しい種類は、contract の種類の表に 1 件足す。足すものは、申請と応答の種類ごとの欄とその検査、出来事の `payload` と添付、コンソールの `title` と `fields` である。共通の欄、状態、口、`penelope-access`、コンソールと家の窓口の画面は変えない。

- 種類ごとに ADR を書き、何が許可を守るかを決める。`ssh` の守りは、対象のノードが証明書を自分で確かめることにある。応答を受け取る側が確かめない種類は、同じ形に乗せても同じ守りにならない。
- 秘密を渡す種類は、応答には秘密でない参照だけを入れ、秘密を渡す道を自分の ADR で決める。
