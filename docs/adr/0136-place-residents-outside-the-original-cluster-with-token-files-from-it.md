# 0136. 住人を元のクラスタの外の Kubernetes に置き、身元は元のクラスタの ServiceAccount の token をファイルで渡す

- Date: 2026-12-20
- Status: Accepted（Decision 項 9 の、元のクラスタが落ちている間は眠っている住人を起こせない点を [ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) で置き換え）

## Context

これまでの配置は、どの住人も 1 つの Kubernetes のクラスタに置いてきた。家、家の前に立つ gated、A2A の相手の係、モデルへの要求をまとめる llm-proxy、画像を描く sd-webui も同じクラスタにある。本 ADR では、このクラスタを「元のクラスタ」と呼ぶ。

オーナーは、元のクラスタを運用する住人を、元のクラスタの外の機械に住ませたい。理由は 2 つある。

- 住人は、自分が乗っているクラスタの版上げやストレージの入れ替えを任せられない。作業の途中で自分の Pod が止まりうるためである。
- 元のクラスタが落ちると、その上の住人も全員黙る。何が起きたかを調べてオーナーに知らせる者がいない。

最初は新しい住人を 1 人、家の LAN にある小さな arm64 の機械に置く。機械には 1 台だけの Kubernetes（k3s など）を入れる。本 ADR では、この Kubernetes を「外のクラスタ」、その機械を「外の機械」と呼ぶ。うまくいけば、元のクラスタを運用している住人も移す。家・gated・係・llm-proxy・sd-webui は元のクラスタに残る。

外のクラスタに置くと、身元が問題になる。

- 住人の身元は ServiceAccount の token である。いまは Pod の projected volume で、kubelet が元のクラスタの token を作り直してファイルに置く。
- その token を使うのは 3 か所である。Sentinel は鍵の出どころ（`source.file`）として、gated の向こうの家、係の A2A、llm-proxy への要求のサロゲートを差し替える。receivers の家のプラグインは、家との同期（`sync`）に付ける。backend は、A2A とたんすの贈り物の送り手の token を TokenReview で確かめるとき、自分の token を API server に出す。
- 外のクラスタの Pod の projected token は、外のクラスタの API server が署名する。gated、家、元のクラスタの TokenReview は、元のクラスタが署名した token しか認めない。

一方、3 か所とも token をファイルから使うたびに読み直す（References）。Sentinel と backend は API server の URL と CA を設定で受け取れる。ファイルを外から置き直せば、penelope のコードを変えずに元のクラスタの身元を使える見込みがある。gated は token が Pod に結び付いているかを見ない。TokenRequest で取った token も、audience と期限が合えば認める。

## Decision

適用範囲は、住人を元のクラスタの外の Kubernetes に置く配置である。元のクラスタの中に置く配置は変えない。Pod の形（Pod の形の仕様。References）、4 つのコンテナの役目、`deploy/kubernetes/base/` は、どちらの配置でも同じである。

### 1. 住人は、元のクラスタの外の Kubernetes に置いてよい

- 住人の Pod は、元のクラスタの外の別の Kubernetes に置いてよい。Pod の形と kustomize の base は変えない。違いは overlay に置く。
- Kubernetes 以外の入れ物（Docker Compose など）は対象にしない。base、overlay、backup の CronJob をそのまま使えないためである。

### 2. 住人の身元は、元のクラスタの ServiceAccount のままにする

- 住人の身元は、元のクラスタの ServiceAccount である。家の設定、gated の許可、係の許可、A2A の送り手の一覧には、元のクラスタの ServiceAccount を載せる。
- 外のクラスタの ServiceAccount の token を、元のクラスタの相手に出さない。元のクラスタは外のクラスタの署名を信用しない。

### 3. 外のクラスタの取り直し係が、元のクラスタの token を Secret に書く

- 外のクラスタに取り直し係を置く。取り直し係は、元のクラスタの TokenRequest で、住人の ServiceAccount の token を audience ごとに取り、外のクラスタの Secret に書く。
- 3 か所は、その Secret を mount したファイルを読む。Sentinel の鍵の出どころ、receivers の家のプラグインの token、backend の TokenReview に使う自分の token である。backend が尋ねる先は、元のクラスタの API server とその CA にする。
- Secret の volume は、更新がファイルに届く形で mount する。ファイルだけを `subPath` で mount すると、kubelet が Secret の更新を届けない。
- token はコンテナごとに、使う audience のものだけを mount する。元のクラスタの API server の audience の token は、TokenReview を使うなら backend に、元のクラスタの API を住人に使わせるなら Sentinel にだけ渡す。base が Sentinel に mount する外のクラスタの projected token は、差し替えるか外し、残さない。sandbox には mount しない。Pod は token を自動では mount しない（ADR-0004 の Decision「鍵は Sentinel が持つ」のまま）。
- 元のクラスタの API server の CA も同じ Secret などで渡す。CA は token と違い使うたびには読まれないので、取り直し係は CA を消さず、CA を替えたら Pod を作り直す。
- 取り直し係の image と CronJob などの実装は、配置のリポジトリが持つ。penelope が持つのは、Secret のファイルを読む側の契約（Kubernetes の配置の見本の「元のクラスタの外に置く」。References）だけである。

### 4. 取り直し係に渡す権限は、token の作成だけにする

- 元のクラスタで取り直し係に渡すのは、住人の ServiceAccount 1 つの `serviceaccounts/token` の `create` だけである。ほかの ServiceAccount の token、読み取り、ほかの資源には権限を渡さない。
- 外のクラスタで取り直し係に渡すのは、書き込む Secret の更新だけである。
- 取り直し係が元のクラスタに出す資格は、外のクラスタの Secret に置き、取り直し係だけが読めるようにする。住人の Pod には mount しない。

### 5. token の寿命は短くし、寿命の半分を過ぎる前に取り直す

- token の寿命は短くする。元のクラスタが落ちている間は、token を受ける gated・家・係・API server も落ちている。寿命を長くしても、その間に使える先が増えない。漏れたときの害だけが長く続く。
- 取り直しは、前の token の寿命の半分を過ぎる前に行う。Secret の更新がファイルに届くまでの遅れがあっても、期限の前に新しい token が届く間隔にする。
- 寿命と間隔の値は、配置のリポジトリが決める。

### 6. 守る対象と、失敗したときの倒し方

- 守る対象は、元のクラスタでの住人の身元である。住人の token と、取り直し係の資格がこれに当たる。
- 取り直しに失敗したら、取り直し係は前の token を残す。空のファイルや書きかけの token を書かない。前の token の期限が切れたら、相手が要求を断る。断られる側に倒す。
- 失敗しても、外のクラスタの ServiceAccount の token や、期限の無い token に切り替えない。
- Secret は外のクラスタに残り続ける。元のクラスタが落ちている間に住人の Pod を作り直しても、期限切れの token で Pod は起動する。起動のときに、backend は token のファイルが読めるかだけを、receivers の家のプラグインはファイルの中身が Bearer の token の形をしているかだけを見る。期限は見ない。Sentinel は使うときに読む。
- 取り直し係の資格が漏れたときは、元のクラスタで取り直し係の権限を外す。すでに出た token を止めるときは、元のクラスタで住人の ServiceAccount を作り直す。元のクラスタの資源（Secret など）に結び付けずに出した token は、1 つずつは取り消せないためである。結び付けて取るかは配置が決める。

### 7. 外の配置のモデルへの要求は、元のクラスタの llm-proxy を通さない

- 外の配置は、元のクラスタの llm-proxy をモデルへの要求に使わない。元のクラスタが落ちると、住人の考える力も止まるためである。
- 外のクラスタに自分の llm-proxy を置くか、Claude bridge のように Sentinel から上流へ直接出る（ADR-0125 の Decision 項 4（本物のトークンは Sentinel だけが持つ））。どちらを選ぶかは配置が決める。penelope の変更は無い。

### 8. 外からの入口は、元のクラスタの Ingress から外の機械へ通してよい

- 個人のページと webhook は、元のクラスタの Ingress から外の機械へ通してよい。元のクラスタが落ちている間は届かない。これを受け入れる。
- A2A、Alertmanager の webhook、家との同期は、家の中の網で届く。外へ新しく公開しない。

### 9. 家に届かない間の住人は、ADR-0108 の Decision 項 6（家が止まったときの扱いは変えない）のとおりに動く

> [ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) により、コンソールを有効にした配置では、元のクラスタが落ちていても、外のクラスタで backend のコンテナに `exec` できればコンソールから眠っている住人を起こせる。止まっている住人の再開は家からだけのままである。

外のクラスタの住人は、元のクラスタや家が落ちても動き続ける。そのとき、いまのコードは次のように動く。外の配置のためにこの振る舞いを変えない。

- `reply`・`dm`・`react` と CLI `house` は、家の答えを時間を区切って待ち、届かなければ失敗か、確かめられなかったことを返す。ターンは続き、待ち行列は詰まらない。別の届け先へは送り直さない。
- Slack の出来事に答える口（`slackctl post`）は、家を通らない。Slack で答えられる。
- receivers の家のプラグインは、同期に失敗すると間を延ばしながら試し直し、家が戻ればつなぎ直す。ほかのプラグイン（Slack・webhook）と backend の取り込みは止まらない。
- heartbeat、予約、夜の切り替えは、家に依らない。家の様子は heartbeat から消えるだけである。
- オーナーが住人を起こす道（個人のページと家）と、止めた住人を再開する道（家だけ。ADR-0134 の Decision 項 6（家を離れているエージェントは、オーナーが家から止められる））は、どれも元のクラスタを通る。元のクラスタが落ちている間は、眠っている住人を起こせず、止まっている住人を再開できない。
- backend の TokenReview は元のクラスタの API server に尋ねる。元のクラスタが落ちている間は、TokenReview で確かめる A2A とたんすの贈り物を断る（答えが得られないものとして `503`）。

### 10. 外の機械そのものの見張りは、配置が持つ

- 外の機械と外のクラスタの見張り（元のクラスタの監視と、元のクラスタの外の見張り）は、配置が持つ。penelope は持たない。

### 本 ADR で決定しないこと

- 取り直し係の実装、token の寿命と取り直しの間隔の値、取り直し係の資格の形、住人に渡す元のクラスタの権限（委譲先: 配置のリポジトリ）
- 外のクラスタに置く llm-proxy が呼び手を確かめる方法（委譲先: llm-proxy のリポジトリ。References）
- 外の機械と外のクラスタの見張り、回線が落ちたときの切り替え、非常時の入口（委譲先: 配置のリポジトリ）
- 元のクラスタが落ちている間に、眠っている住人をオーナーが起こす道と、止まっている住人を再開する道（委譲先: 必要になったときの新しい ADR。いまの決まりは ADR-0091 の Decision 項 2（個人のページと家から同じ操作を呼ぶ）と ADR-0134 の Decision 項 6（家を離れているエージェントは、オーナーが家から止められる））
- Kubernetes 以外の入れ物に置くこと（委譲先: 必要になったときの新しい ADR）

## Consequences

- 住人を、自分が運用するクラスタの外に置ける。元のクラスタが落ちても、住人は考え、Slack で話し、元のクラスタを調べられる。
- penelope のコードは変わらない。base と Pod の形も同じなので、元のクラスタの中の配置と外の配置で、版の上げ方と backup が同じである。
- 外の配置には、取り直し係という部品が 1 つ増える。取り直し係が止まると、寿命が尽きた時点で家・係・A2A の確かめが止まる。取り直し係の失敗を見張ることが、配置の仕事に加わる。
- 取り直し係の資格は、住人の身元をいつでも作れる資格である。外のクラスタに長く置く資格が 1 つ増える。権限を 1 つの ServiceAccount の token の作成に絞り、住人の Pod には見せないことで、この資格を受け入れる。
- 元のクラスタが落ちている間は、家・係・sd-webui・個人のページ・webhook と、TokenReview で確かめる A2A・たんすの贈り物は使えない。外の住人は Slack で話し、自分の llm-proxy か直接の上流で考える。眠っている住人を起こす道と、止まっている住人を再開する道は無い。

## Alternatives Considered

- **Docker Compose で外の機械に置く。** Pod の形は Compose に写せる。ただし manifest を 2 通り持つことになり、backup の CronJob も作り直しになる。base をそのまま使える 1 台の Kubernetes を選んだ。
- **外のクラスタの署名も信用させる。** gated、家、backend の TokenReview に、2 つ目の発行元を足す。3 つの部品の変更が要り、元のクラスタが別のクラスタの身元を受け入れるようになる。採らなかった。
- **期限の無い token を一度だけ写す。** 取り直し係は要らない。漏れたときに止める方法が ServiceAccount の作り直ししかなく、害がいつまでも続く。採らなかった。
- **penelope が自分で TokenRequest を呼ぶ。** Sentinel の鍵の出どころ、receivers、backend の 3 か所に、元のクラスタへの資格と取り直しを足す。鍵の出どころはすでにファイルで差し替えられる（ADR-0004 の Decision「後で UI からサービスをつなぐことを塞がない」）。ファイルの外で足りるので採らなかった。

## Related ADRs

- Superseded by（一部）: [ADR-0137 オーナーは backend のコンテナのコンソールから本体のセッションに直接話しかけ、ターンを書きかけから見る](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)（Decision 項 9（家に届かない間の住人は、ADR-0108 の Decision 項 6（家が止まったときの扱いは変えない）のとおりに動く）の、元のクラスタが落ちている間は眠っている住人を起こせない点。コンソールを有効にした配置では、外のクラスタで backend のコンテナに `exec` できればコンソールから起こせる。止まっている住人の再開は家からだけのまま）
- Related: [ADR-0001 1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md)（Pod の形は変えない）
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)（Decision「鍵は Sentinel が持つ」の、鍵のファイルを使うたびに読み直すこと、token を自動で mount しないこと、sandbox に token を置かないことは変えない。外の配置では、projected token の代わりに取り直し係が書く Secret のファイルを mount する）
- Related: [ADR-0010 人は GitHub OAuth で、A2A の送り手は ServiceAccount の token で確かめる](0010-github-oauth-for-people-tokenreview-for-a2a.md)・[ADR-0018 A2A の依頼は backend が Task として持って出来事にし、送り手は差し替えられる確かめ方で確かめる](0018-a2a-tasks-in-the-backend-and-replaceable-sender-checks.md)（TokenReview で尋ねる先を元のクラスタの API server にする。確かめ方は変えない）
- Related: [ADR-0091 オーナーは記憶の整理を終えて眠っているエージェントを起こせる](0091-let-the-owner-wake-a-sleeping-agent.md)（「本 ADR で決定しないこと」の、眠っている住人を起こす道）
- Related: [ADR-0134 オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)（`dm` と家からの出入り。Decision 項 6（家を離れているエージェントは、オーナーが家から止められる）の、再開の道が家だけであること）
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)（Decision 項 6（家が止まったときの扱いは変えない）を、外の配置でもそのまま当てる）
- Related: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md)（Decision 項 4（本物のトークンは Sentinel だけが持つ）。元のクラスタの llm-proxy を通らないモデルへの要求の例）

## References

- [Pod の形の仕様](../pod.md)（2026-12-20 確認）: 4 つのコンテナ、volume、ServiceAccount の token の渡し方
- [Kubernetes の配置の見本](../../deploy/kubernetes/README.md) の「元のクラスタの外に置く」（2026-12-20 確認）: 取り直し係の契約と Secret の mount
- [llm-proxy](https://github.com/yuanying/llm-proxy) のリポジトリ（2026-12-20 確認）: 外のクラスタに置く llm-proxy の呼び手の確かめ方の委譲先

- [`internal/credentials/credentials.go`](../../internal/credentials/credentials.go) の `Files.Key`（2026-12-20 確認）: Sentinel は鍵のファイルを差し替えのたびに読み直す
- [`packages/receivers/src/plugins/house.ts`](../../packages/receivers/src/plugins/house.ts) の `house.create`・`poll`・`sync`（2026-12-20 確認）: 起動時に token の形を確かめ、`sync` ごとに読み直す。失敗は 2 秒から倍にして 30 秒まで間を空けて試し直し、heartbeat の様子を消す
- [`packages/receivers/src/server.ts`](../../packages/receivers/src/server.ts) の `connections`（2026-12-20 確認）: 接続の種類のプラグインは別々に動く
- [`packages/backend/src/config.ts`](../../packages/backend/src/config.ts) の `senderIngress` と [`packages/service-account-auth/src/tokenreview.ts`](../../packages/service-account-auth/src/tokenreview.ts) の `TokenReview.review`（2026-12-20 確認）: API server の URL と CA は設定から取り、CA は起動時に 1 度読む。自分の token は尋ねるたびに読み直し、起動時は token のファイルが読めるかだけを見る。`packages/backend/src/app.ts` の `senderChecks` で、同じ確かめ方を A2A とたんすの贈り物が使う
- [`internal/config/config.go`](../../internal/config/config.go) の `Load`（2026-12-20 確認）: Sentinel は `upstream_ca` を設定を読むときに読む
- [`packages/backend/src/plugin-api.ts`](../../packages/backend/src/plugin-api.ts) の `/v1/pause` と [`packages/backend/src/ui-api.ts`](../../packages/backend/src/ui-api.ts) の `POST /api/wake`（2026-12-20 確認）: 再開は取り込み口（家のプラグインの中継）だけ、起床は個人のページと取り込み口
- [`packages/runner/src/house-tools.ts`](../../packages/runner/src/house-tools.ts) の `postHouseSpeech`・`reactInHouse`・`movedOut`、[`packages/sandbox-tools/src/house.ts`](../../packages/sandbox-tools/src/house.ts)（2026-12-20 確認）: 家への要求は 2〜10 秒（画像付きの発言は 60 秒）で打ち切る。`reply`・`dm` は失敗を、`react` は届かないとき確かめられなかったことを返す
- [`packages/backend/src/plugin-notes.ts`](../../packages/backend/src/plugin-notes.ts) の `PluginNotes`（2026-12-20 確認）: プラグインが預けた様子は 15 秒で消え、heartbeat はそれ無しで入る。backend は家へ要求を出さない
- gated の [`internal/serviceaccount/serviceaccount.go`](https://github.com/yuanying/gated/blob/bd4e00f/internal/serviceaccount/serviceaccount.go) の `Judge`・`precheck`（bd4e00f、2026-12-20 確認）: audience、期限、TokenReview の結果だけを見て、token が Pod に結び付いているかは見ない
- Kubernetes「Secrets」の「Using Secrets as files from a Pod」（https://kubernetes.io/docs/concepts/configuration/secret/ 、2026-12-20 確認）: mount した Secret は更新が届くが、`subPath` で mount したものには届かない
- Kubernetes「Managing Service Accounts」の「TokenRequest API」と「Delete/invalidate a short-lived ServiceAccount token」（https://kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/ 、2026-12-20 確認）: TokenRequest で期限付きの token を取れる。資源に結び付けた token はその資源を消すと無効になる。結び付けない token は 1 つずつは取り消せず、ServiceAccount を作り直すと全部が無効になる
- オーナーの決定の記録（非公開、2026-12-20 確認）: 外の機械に 1 台の Kubernetes を置く、身元を取り直し係で渡す、llm-proxy を外に置く、入口を元のクラスタの Ingress から通す
