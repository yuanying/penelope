# Kubernetes の配置の見本

penelope の Pod（[docs/pod.md](../../docs/pod.md)）を Kubernetes で動かすための、kustomize の見本である。
1 人のエージェントを 1 つの名前空間に、1 つの StatefulSet（replicas 1）で置く。

- この見本は **v0.35.0** に合わせてある。`example/` の設定（X 検索のコネクタ、backup が読む metrics など）は、それより古い版の image に無いものを使う。別の版を使うときは、その版の tag の `deploy/kubernetes/` を写す。
- 道具の使い方と誰にも同じ skill（`self-portrait`・`goals` など）は sandbox の image の skill に入っている（[ADR-0035](../../docs/adr/0035-tool-usage-and-shared-skills-as-image-skills.md)）。アバターは記憶の `/memory/avatar/` で育つ（[ADR-0036](../../docs/adr/0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md)）。配置が渡すのは、その配置だけのことである。
- natsumi のインスタンスから移すなら、[natsumi からの移行の手引き](../../docs/migrate-from-natsumi.md)に沿って、この見本から新しい配置を作る。
- `example/` の値はすべて作りものである。そのままでは動かない。下の「置き換える値」を自分のものにする。

## 置き場

| 場所 | 中身 |
| --- | --- |
| `base/` | 誰にも同じもの。StatefulSet（4 つのコンテナと init container）、init の台本（`init/`）、PVC 2 つ、Service、ServiceAccount |
| `components/access/` | 任意の部品。コンソールと期限付きの許可の申請（下の「期限付きの許可」） |
| `components/backup/` | 任意の部品。睡眠完了後、または前回から 24 時間たったら写す CronJob（下の「backup」） |
| `example/` | 1 人分の overlay の例。設定の ConfigMap、Ingress、名前空間、image の版、Slack・A2A・sd-webui・X 検索・自分のアバターの例 |
| `migrate/` | natsumi から移すときに 1 回だけ使う、作業用の Pod と予約を移す道具（[natsumi からの移行の手引き](../../docs/migrate-from-natsumi.md)） |
| `example_test.go` | `example/` の設定どうしが合っていることの確かめ（`make test`） |

`base/` はそれだけでは組めない。overlay が下の「overlay が渡すもの」を揃えて初めて組める。

## 組み方

`example/` を自分の配置のリポジトリに写し、`base/` は版を指して読む。

```yaml
# kustomization.yaml（自分のリポジトリ）
resources:
- https://github.com/yuanying/penelope//deploy/kubernetes/base?ref=v0.35.0
components:
- https://github.com/yuanying/penelope//deploy/kubernetes/components/backup?ref=v0.35.0
images:
- name: ghcr.io/yuanying/penelope-sentinel
  newTag: v0.35.0
# backend・sandbox・receivers も同じ版にする
```

`base/` を写して使ってもよい。そのときは版を上げるたびに、その版の `base/` と見比べる。

組んで確かめ、入れる:

```sh
kubectl kustomize <overlay>            # 組めることを確かめる
kubectl apply -k <overlay>
```

ConfigMap には中身のハッシュが名前に付くので、設定を変えて入れ直すと Pod が作り直される。

## 名前

名前空間ごとに 1 人で、`base/` の名前は変えない。[natsumi からの移行の手引き](../../docs/migrate-from-natsumi.md)もこの名前を指す。

| 種類 | 名前 | 中身 |
| --- | --- | --- |
| StatefulSet | `penelope` | Pod は `penelope-0` |
| PersistentVolumeClaim | `penelope` | subPath `home/`（sandbox の `/home/agent`。Pi の設定とセッション）・`backend/`（backend の SQLite と画像の写し）・`sources/`（`/sources`） |
| PersistentVolumeClaim | `penelope-memory` | subPath `memory/`（`/memory` の作業ツリーと `.git`） |
| Service | `penelope` | `http`（80 → backend の 8080）・`webhooks`（8081 → receivers） |
| ServiceAccount | `penelope` | RBAC は付けない |
| CronJob・PVC（backup） | `penelope-backup` | `components/backup/` を使うときだけ |

PVC の大きさ（`penelope` 20Gi、`penelope-memory` 5Gi）と StorageClass は、overlay の patch で変える。Go と Node のキャッシュが HOME に溜まるので、`penelope` は大きめにしてある。

## overlay が渡すもの

| 種類 | 名前 | 使うコンテナ | 中身 |
| --- | --- | --- | --- |
| ConfigMap | `penelope-backend-env` | backend | 環境変数（[docs/backend.md](../../docs/backend.md) の「設定」）。例は `example/backend.env` |
| ConfigMap | `penelope-sandbox-env` | sandbox、backend と receivers（`TZ` のみ） | 環境変数。名前・役目・オーナー・モデル・サロゲート・宛先・配置の時間帯。例は `example/sandbox/env` と `example/sandbox/surrogates.env` |
| ConfigMap | `penelope-models` | sandbox（init が HOME に書く） | Pi の `models.json` |
| ConfigMap | `penelope-sentinel` | Sentinel | `sentinel.yaml`（[docs/sentinel-config.md](../../docs/sentinel-config.md)） |
| ConfigMap | `penelope-connectors` | sandbox | その配置だけのコネクタの文書 `<名前>.md` |
| ConfigMap | `penelope-receivers` | receivers | `config.json`（[docs/receivers.md](../../docs/receivers.md)）。受けるものが無ければ `{"plugins": []}` |
| ConfigMap | `penelope-skills` | init container skills | 任意。その配置だけの skill（下の「skill」） |
| Secret | `penelope-sentinel-ca` | Sentinel、sandbox（証明書だけ） | Sentinel の CA（`kubernetes.io/tls`） |
| Secret | `penelope-sentinel` | Sentinel | 本物の鍵。キーごとに `/run/secrets/penelope-sentinel/keys/<キー>` |
| Secret | `penelope-backend` | backend | `github-client-secret` |
| Secret | `penelope-receivers` | receivers | 任意。受信の鍵。キーごとに `/run/secrets/penelope-receivers/<キー>` |

base が決めている場所:

| 場所 | 中身 |
| --- | --- |
| backend `PENELOPE_LISTEN` | `[::]:8080` |
| backend `PENELOPE_DATABASE` | `/var/lib/penelope/backend.sqlite` |
| backend `PENELOPE_GITHUB_CLIENT_SECRET_FILE` | `/run/secrets/penelope-backend/github-client-secret` |
| sandbox `PENELOPE_BACKEND_URL` | `https://backend.penelope.internal`（Pod の `hostAliases`。Sentinel が backend の socket へつなぐ） |
| sandbox `PENELOPE_CONNECTORS_DIR` | `/etc/penelope/connectors` |
| sandbox `PENELOPE_OWNER_SKILLS_DIR` | `/skills` |
| sandbox `PENELOPE_IMAGE_SKILLS` | 未設定（共通の image の skill が一覧の対象） |
| Sentinel の受け口 | `15001`（TCP）・`15053`（名前解決）。`sentinel.yaml` の `listen` をこれに合わせる |
| Sentinel の API server 向けの token | `/run/secrets/penelope-sentinel/kube/token`・`ca.crt`（`kubernetes.default.svc` を登録するときに使う） |

## 置き換える値

`example/` の作りものの値と、置き換えるもの:

| 場所 | 値 | 置き換えるもの |
| --- | --- | --- |
| `kustomization.yaml` | `namespace: penelope`、`namespace.yaml` | 名前空間 |
| `kustomization.yaml` | `images` の `newTag` | 使う版。4 つとも同じ版で、`base/` と `components/` を読む `ref` も同じ版にする |
| `backend.env`・`sandbox/env` | `https://penelope.example.com` | backend に届く公開の URL |
| `backend.env` | `PENELOPE_GITHUB_CLIENT_ID`・`PENELOPE_OWNER_GITHUB_ID` | GitHub の OAuth App の client ID と、オーナーの数値の user ID（`gh api users/<名前> --jq .id`） |
| `sandbox/env` | `TZ` | 配置の時間帯。base が backend と receivers にも同じ値を渡す。省略時は UTC。backend だけ上書きする場合は `backend.env` の `PENELOPE_TIME_ZONE` を使う（[ADR-0112](../../docs/adr/0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)） |
| `backend.env` | `PENELOPE_HEARTBEAT_MINUTES`、`PENELOPE_HEARTBEAT_JITTER_MINUTES` | [heartbeat](../../docs/backend.md#heartbeat) の待ち時間と任意の揺らぎ。眠りの既定は [backend の設定](../../docs/backend.md#設定) |
| `backend.env` | `PENELOPE_AVATAR=example`、`PENELOPE_AGENT_NAME` | 最初に写すアバターと、UI に出す名前（下の「アバター」） |
| `sandbox/env` | `PENELOPE_NAME` | システムプロンプトに入る名前。`PENELOPE_AGENT_NAME` と同じにする |
| `sandbox/env` | `PENELOPE_ROLE`・`PENELOPE_OWNER` | 役目とオーナー（システムプロンプトに入る） |
| `sandbox/env`・`sandbox/models.json` | `PENELOPE_MODEL=openai/gpt-5.5`、provider `openai` | Pi の既定のモデルと選べるモデルの定義 |
| `sandbox/env` | `PENELOPE_THINKING`（任意） | 既定の思考の深さ。未指定は Pi の設定に従う |
| `sandbox/env` | `PENELOPE_MEMORY_TIDY`（任意、既定 `off`） | `on` で[毎晩、整理係が大きな本文を最大 3 件分け、見直す本文を選んで片付け、目次を整える](../../docs/sandbox-api.md#目次と毎晩の整理)。次のセッションで本体に一番上の目次を渡す。最近の要約とは独立。`off` に戻しても目次と分割後のファイルは残る。 |
| `sandbox/env` | `PENELOPE_RECENT_MEMORY`（任意、既定 `off`） | `on` で[夜に日記を要約し、次のセッションで本体に渡す](../../docs/sandbox-api.md#最近の出来事と習慣)。夜のモデルと `TZ` は共通。`off` に戻しても要約ファイルは残る。 |
| `sandbox/env` | `PENELOPE_NIGHT_MODEL`（任意、見本では未設定） | 夜の照合係と整理係の既定のモデル（`<provider>/<model>`）。未指定は日中のモデル（下の「モデルの設定」） |
| `sandbox/env` | `PENELOPE_NIGHT_THINKING`（任意、見本では未設定） | 夜の照合係と整理係の既定の思考の深さ。未指定は日中の思考の深さ（下の「モデルの設定」） |
| `sandbox/env` | `PENELOPE_OWNER_EXTENSIONS_DIR`（任意、見本では未設定） | オーナーの Pi 拡張を読み取り専用で mount した絶対パス（下の「Pi 拡張」） |
| `sandbox/surrogates.env`・`sandbox/models.json`・`sentinel/sentinel.yaml` | `surrogate-example-*` | 自分のサロゲート（下の「サロゲート」） |
| `sentinel/sentinel.yaml` | `api.openai.com`・`sd-webui.example.com`・`helper.agents.example.com`・`llm-proxy-xai.example.com` | 鍵を差し替えるホスト |
| `sandbox/surrogates.env` | `SDCTL_URL`・`X_SEARCH_URL` | sd-webui・xAI モードの llm-proxy の URL |
| `sandbox/env` | `X_SEARCH_MODEL` | X 検索に使う Grok のモデル ID（Pi のモデルとは別） |
| `receivers/config.json`・`connectors/slack.md` | ワークスペース `work` | Slack のワークスペースの短い名前 |
| `connectors/*.md` | ホスト・token の環境変数・宛先 | その配置のもの |
| `patches/statefulset.yaml` | `AVATAR_REPO` など | 自分のアバターの置き場と名前（下の「アバター」） |
| `patches/statefulset.yaml` | audience `a2a`・`https://auth.example.com` | A2A の相手・gated がそれぞれ求める ServiceAccount の token の audience |
| `ingress.yaml` | `ingressClassName: example`、ホスト、`penelope-tls` | 使う Ingress と証明書 |
| `skills/skills.list` | 上流の skill | 要る skill（要らなければ ConfigMap ごと消す） |

## サロゲート

sandbox には本物の鍵を置かず、サロゲート（代わりの値）を置く。Sentinel が登録したホストへの要求で、サロゲートを本物の鍵に差し替える（[ADR-0004](../../docs/adr/0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)）。

- 1 つの鍵に 1 つのサロゲートを決め、sandbox の置き場（`sandbox/surrogates.env` か `sandbox/models.json`）と `sentinel/sentinel.yaml` の `surrogate` の両方に同じ値を書く。
- 16 バイト以上で、登録ごとに違う値にする（同じ値が 2 つあると Sentinel は起動しない）。例: `echo "surrogate-model-$(openssl rand -hex 16)"`。
- サロゲートは秘密ではないが、見本の値は使い回さない。
- 揃っていることは `example_test.go` が `example/` について確かめている。自分の overlay にも同じ確かめを置くとよい。

## Secret の作り方

鍵の値はリポジトリに書かない。名前空間を作ってから、`kubectl create secret` で作る（sealed-secrets・SOPS などで置くなら、同じ名前とキーにする）。

```sh
ns=penelope
kubectl create namespace "$ns"

# Sentinel の CA。Pod を作り直しても変わらないよう、作ったら長く保つ。
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
  -subj "/CN=penelope sentinel CA" -addext basicConstraints=critical,CA:TRUE \
  -addext keyUsage=critical,keyCertSign,cRLSign -keyout ca.key -out ca.crt
kubectl -n "$ns" create secret tls penelope-sentinel-ca --cert=ca.crt --key=ca.key

# Sentinel が差し替える本物の鍵。キーの名前は sentinel.yaml の source の file と揃える。
kubectl -n "$ns" create secret generic penelope-sentinel \
  --from-file=model-api-key=./model-api-key \
  --from-file=slack-bot-token=./slack-bot-token \
  --from-file=sd-webui-token=./sd-webui-token

# backend の GitHub OAuth 用の鍵。
kubectl -n "$ns" create secret generic penelope-backend \
  --from-file=github-client-secret=./github-client-secret

# receivers。キーの名前は receivers/config.json の *_file と揃える。
kubectl -n "$ns" create secret generic penelope-receivers \
  --from-file=slack-work-app-token=./slack-work-app-token \
  --from-file=slack-work-bot-token=./slack-work-bot-token
```

- Slack の bot の token は、receivers（受ける）と Sentinel（`slackctl post` で送る）の両方が使うので、2 つの Secret に同じ値を入れる。Slack App の用意は [docs/receivers.md](../../docs/receivers.md) の「Slack App の用意」。
- GitHub の OAuth App の callback は `<公開の URL>/auth/github/callback`。
- 鍵を変えたら Pod を作り直す（`kubectl -n "$ns" rollout restart statefulset/penelope`）。receivers は鍵を起動のときにだけ読む。

## 記憶の評価

sandbox の image に入る `penelope-memory-eval` は、配置の `PURPOSE.md` にある問いで記憶を評価する。見本の Pod では次のように起動する。

```sh
kubectl -n penelope exec penelope-0 -c sandbox -- penelope-memory-eval
```

既定の出力には問いや答えを含めない。問いの書式、過去の記憶の指定、結果の比較は [記憶評価 CLI の仕様](../../docs/memory-eval.md) を参照。

## モデルの設定

`PENELOPE_MODEL` と `PENELOPE_THINKING` は、オーナーが Web UI の「設定」で選ぶまでの既定である。保存した組は backend の SQLite に残り、本体・サブエージェント・夜の振り返りの次のターンから使う。候補を増やすには sandbox の `models.json` にモデルを追加し、必要な鍵の差し替えは従来どおり Sentinel に設定する。候補には Pi が認証を確認できたモデルだけが出る。候補から保存済みのモデルが外れたら、runner は既定で動き、そのことをログに残す。[Claude bridge](#claude-bridge任意) はこの扱いの例外である。

夜の照合係と整理係は、日中とは別の組で動く（[ADR-0044](../../docs/adr/0044-check-memory-against-records-before-nightly-organization.md)）。`PENELOPE_NIGHT_MODEL` と `PENELOPE_NIGHT_THINKING` はその既定で、オーナーが Web UI の「設定」の「夜の照合係と整理係」で選ぶと、保存した組を使う。保存した組が無ければ日中の組（Web UI で保存した組、無ければ `PENELOPE_MODEL` と `PENELOPE_THINKING`）から始め、書いた方だけを夜の値に替える。`PENELOPE_NIGHT_MODEL` のモデルや保存した夜のモデルを Pi が使えない夜は、runner は日中のモデルの設定で動き、そのことをログに残す。ほかのモデルは探さない。振り返りは日中のセッションなので日中の組のまま。夜に日中と別の provider を選ぶと、照合と整理で渡す記憶と原本はその provider に送られる。

接続先が 1 回に受け付ける画像の上限は、`sandbox/models.json` の provider の定義に `maxImagesPerRequest` を足して指定する。たとえば 3 枚までの `sakura` では、既存の定義に次の項目を足す（既存の `baseUrl`・`api`・`apiKey`・`models` はそのまま）。

```json
{
  "providers": {
    "sakura": {
      "maxImagesPerRequest": 3
    }
  }
}
```

この項目は Pi ではなく runner が起動時に読む。未指定なら制限せず、0 なら画像を送らない。[同梱の OpenAI の見本](example/sandbox/models.json)では上限を指定していない。設定の反映には Pod を作り直す。詳しくは [sandbox の仕様](../../docs/sandbox-api.md#モデル要求の画像の上限) を参照。

日中の本体ターンだけにツールの使い分けや記憶の書き方の補強を加えるには、`sandbox/models.json` の該当モデルの定義に `"promptGuidance": true` を足す。たとえば `sakura` の `example-model` では、次のように既存のモデル項目に加える。既存の接続設定やモデルの他の項目はそのまま残す。

```json
{
  "providers": {
    "sakura": {
      "models": [
        { "id": "example-model", "promptGuidance": true }
      ]
    }
  }
}
```

省略または `false` は補強なし。印を変更したら Pod を作り直す。Web UI でモデルを替えた場合は、切り替え先を使う最初のターンから補強の有無が変わる。

[ツールの繰り返しの歯止め](../../docs/sandbox-api.md#ツールの繰り返しでターンを終えるとき)も、この印を使う。日中の本体、夜の各ターン、サブエージェントが対象で、プロンプトの補強は日中の本体だけのままとする。仮想モデルを使う場合は、ターンの最初の振り分け先の印で決まる。印を省いたモデル、`false` のモデル、Claude bridge には歯止めを掛けない。上限を変える設定はない。

設定用の schema 8 への migration は一方通行である。更新前に SQLite を backup し、版 7 までの backend に戻すときは更新前の backup も戻す。

## Claude bridge（任意）

[ADR-0125](../../docs/adr/0125-load-claude-bridge-from-the-deployment.md) の配置契約。runner がこの契約に対応する版を使う。対象はオーナー自身が管理する配置に限る。
penelope は `sandbox` image をそのまま使い、Claude Code を同梱・配布しない。

### 配置で用意するファイル

- Pod ごとの `emptyDir` を、init container には書き込み可、sandbox には `/opt/penelope/runner/claude-bridge` に読み取り専用で mount する。HOME や `/memory` にはインストールしない。
- 配置の `package.json` と `package-lock.json` に `pi-claude-bridge`、Agent SDK と対象のネイティブパッケージを完全な版と `integrity` で固定する。Pi のピア依存は sandbox と同じ `1.11.0` にそろえる。Opus 5.6 を 100 万トークンのコンテキストで使うには `pi-claude-bridge` を `0.13.4` に固定する。`0.13.3` では Pi が Opus 5.6 を提供しても 20 万トークンになる。
- init container はその lockfile から `npm ci --omit=dev --omit=optional --ignore-scripts` で入れる。`--omit=optional` を使うので、Debian の Linux x64 なら `@anthropic-ai/claude-agent-sdk-linux-x64` を SDK と同じ版の直接依存にする。arm64 では対応する glibc パッケージを使う。npm の integrity 検査を使い、取得や展開に失敗した init container の後から sandbox を起動しない。
- [ADR-0151](../../docs/adr/0151-allow-deployments-to-patch-pi-claude-bridge.md) に従い、配置で内容を固定した小さなパッチを使う場合は、`npm ci` の後に init container で `pi-claude-bridge` だけに当てる。Claude Code、Agent SDK、ほかのパッケージは改変しない。適用前のファイルが想定と違うか、パッチを当てられなければ init container を失敗させる。未改変の bridge で sandbox を起動しない。
- 拡張の入口は `/opt/penelope/runner/claude-bridge/node_modules/pi-claude-bridge/src/index.ts`。runner は通常の Pi 拡張として読み、sandbox に入っている Pi を使う。SDK は同梱の実行可能ファイルを起動する。配置は外部の実行ファイルを指定しない。版を上げるときは lockfile と入口を確認し、同じ sandbox 版で起動とモデル選択を確かめる。
- `PI_CODING_AGENT_DIR` が指す Pi の設定ディレクトリ（既定は `/home/agent/.pi/agent`）の `claude-bridge.json` に、次の設定を読み取り専用で置く。`plan` はオーナーの契約に合わせる。`max` の指定自体は認証や課金先の確認にはならない。実資格情報を使う試験や Extra Usage の設定はオーナーが確認する。

```json
{
  "provider": {
    "plan": "max",
    "systemPromptPreset": false,
    "strictMcpConfig": true,
    "autoMemoryEnabled": false,
    "longContextExtraUsage": false
  }
}
```

### 有効化と資格情報

| sandbox の環境変数 | 値 |
| --- | --- |
| `PENELOPE_CLAUDE_BRIDGE` | `on` で有効。未指定または `off` は読み込まない |
| `CLAUDE_CODE_OAUTH_TOKEN` | 本物のトークンではなく、`sk-ant-oat01-` で始まるサロゲート。Sentinel の登録と同じ値 |
| `CLAUDE_CONFIG_DIR` | `/home/agent/.penelope/claude-bridge`。Pi と Claude Code の両方に同じ値を渡す |
| `NODE_EXTRA_CA_CERTS`・`SSL_CERT_FILE` | 標準 image が指定する、起動時に Sentinel の CA を足したシステムの束 |

オーナーが sandbox の外で `claude setup-token` を実行して作った長期トークンは、配置の Secret に入れる。Sentinel にだけファイルとして mount し、`sentinel.yaml` の `hosts` に完全一致の `api.anthropic.com`（443）、`credentials` の `place: bearer`、サロゲートと `source.file` を登録する。上流の指定は足さない。既存の Bearer 差し替えを使い、ホスト登録に対応するコネクタ文書にもトークンやサロゲートの値を書かない。期限切れや失効時はオーナーがトークンを作り直す。sandbox でログインや refresh はしない。

本番の通信は Pod の TCP の向け直しを使う。Sentinel の受け口を `HTTPS_PROXY` に設定しない。Claude Code の子プロセスには別のプロキシ、`ANTHROPIC_BASE_URL`、`ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、別のクラウド provider やログインの設定を渡さない。`CLAUDE_BRIDGE_DEBUG` や `CLAUDE_BRIDGE_TRACE_DIR`、`CLAUDE_BRIDGE_RECORD_STREAM` で上流の応答を記録しない。Claude Code の子プロセスでは不要な通信とクラウド MCP を無効にする（試作した bridge は `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` と `ENABLE_CLAUDEAI_MCP_SERVERS=0` を設定する）。telemetry や更新のためのホスト登録は足さない。

`CLAUDE_CONFIG_DIR` の `projects/` に Claude Code のセッション、Pi の設定ディレクトリの `claude-bridge/sessions/` に照合用の記録が残る。この専用の Claude Code のディレクトリに、他の HOME の資格情報や設定を写さない。`settings.json` は空の設定を読み取り専用で置き、ユーザーの hooks・プラグイン・認証の上書きを読み込ませない。Pi のセッションが正本で、ここから記憶や翌日の会話を始めない。

### 選択と失敗

- 個人ページとサブエージェントの仕事では、拡張が登録した利用可能な Opus と Sonnet の新しい 2 版ずつを選べる。日付つきの ID は含めない。日中・夜・サブエージェントの既定や、閉じていない仕事で明示した古い版も、利用できる間は[候補に残る](../../docs/sandbox-api.md#モデルの設定)。
- bridge や Pi の更新で新しい版が登録されると、候補だけが替わる。既定や保存した選択は替わらない。起動時に対象の版が 1 つも登録されなければ runner がログに残す。
- `models.json` で同じ provider を定義しない。配置の既定には bridge を指定せず、bridge の選択は個人ページで行う。日中の選択は夜の振り返りと、仕事ごとの指定も専用の既定もないサブエージェントにも使う。照合と整理では別指定がなければ日中のモデルを使う。拡張を夜のセッションで読む場合も、Claude Code の組み込みの道具は渡さず、Pi のファイル操作の制限を保つ。
- 無効、入口や設定の欠落、読み込みエラーでは bridge を新規候補に出さない。有効にした配置で候補が出なければ、runner のログで `Claude bridge` を探す。ログは不足する設定名、入口の有無、読み込みや登録の失敗を示し、エラーの原文は載せない。個人ページでは他のモデルを選べる。選択済みの bridge が使えない場合と、使用中の枠切れ・認証失敗では、既定や日中のモデルで代用しない。
- runner は既存の `result: failed` と `reason` で、日中・サブエージェントのターンや夜の段の失敗を backend に報告する。理由にはモデル ID と、認証失敗なら鍵の確認、枠切れなら待つか設定を変える、設定不備なら配置の確認、という区別を出す。一時的な 429 だけで利用枠切れとは断定しない。上流の生の応答や資格情報を理由・ログに写さない。オーナーには個人ページの[活動の記録と未確認の失敗の札](../../docs/ui-api.md#まだ見ていない失敗と見た)で知らせる。新しい push 通知や自動切り替えは加えない。

## X 検索（任意）

`x-search` skill を含む sandbox image と、gated の背後で稼働する [xAI モードの llm-proxy](https://github.com/yuanying/llm-proxy) が必要である。`X_SEARCH_URL` はその HTTPS オリジン（`/v1` は付けない）、`X_SEARCH_MODEL` はそのログインで使える Grok のモデル ID にする。ホストは `sentinel.yaml` と `connectors/x-search.md` にも同じものを書く。

`patches/statefulset.yaml` の例では、gated の `--serviceaccount-audience` を指定した projected token を Sentinel にだけ mount する。Sentinel が `X_SEARCH_TOKEN` のサロゲートをこの token に差し替える。gated の `NetworkRole` で `POST /v1/responses` を対象にし、Pod の ServiceAccount を `NetworkRoleBinding` と llm-proxy の `--allowed-subjects` の両方で許す。xAI のログインは llm-proxy が持ち、Pod には置かない。

X 検索を使わない場合は、`X_SEARCH_*` の環境変数、コネクタ（`kustomization.yaml` の参照も含む）、Sentinel のホスト登録、`patches/statefulset.yaml` の `x-search-token` volume と mount を外す。

## 家を有効にする

見本は既定で家に接続しない。家、receivers、sandbox の同じ版の image を使う。家は別に用意し、[家の設定](../../docs/house/config.md)の `agents` と gated の許可にこの Pod の ServiceAccount を載せる。出かけているときに `reply` を届ける相手は、家の `owner_login` で設定する。gated では `GET /v1/agent/house`、`POST /v1/agent/rooms/<room-id>/enter`、`DELETE /v1/agent/room`、`POST /v1/agent/reply`、`POST /v1/agent/sync`、`PUT /v1/agent/access-approvals`、`GET /v1/agent/images/<image-id>` を許可の対象にする。

1. [`house/statefulset.yaml`](example/house/statefulset.yaml) を `kustomization.yaml` の `patches` に加える。`audience` は gated の `--serviceaccount-audience` に合わせる。token の mount は receivers と Sentinel だけに置く。
2. [`house/receivers-entry.json`](example/house/receivers-entry.json) の項目を `receivers/config.json` の `plugins` に足す。`url` は配置の値に替える。旧版のプラグインに `owner_id` を設定していた場合は削除する。
3. `backend.env` の `PENELOPE_INLINE_SOURCES` に `house` を足す。有効化の `source` を変えた場合は、その値を足す。
4. `sandbox/surrogates.env` で `HOUSE_URL` に家の HTTPS オリジン、`HOUSE_TOKEN` にサロゲートを設定する。`sentinel/sentinel.yaml` の `hosts` にそのホストを登録する。同じサロゲートを使い、鍵の出どころを projected token にする。

   ```yaml
   - name: house.example.com
     credentials:
       - place: bearer
         surrogate: surrogate-example-house-0001
         source: { file: /run/secrets/penelope-house/token }
   ```

5. [`house/house.md`](example/house/house.md) のホストと受信元を配置に合わせる。`kustomization.yaml` の `penelope-connectors.files` に `house/house.md` を足す。

## アバター

アバター（名前、表情の画像、姿の `appearance.yaml`、描画の既定の `sdctl-params.yaml`）は記憶の `/memory/avatar/` にあり、エージェントが育てる（[ADR-0036](../../docs/adr/0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md)、[docs/backend.md](../../docs/backend.md) の「アバター」）。

- backend は起動のとき、`/memory/avatar/` が無ければ、`PENELOPE_AVATAR` の名前のアバターを、`PENELOPE_AVATARS_DIR`（あれば）、image の基本のアバターの順に探して写し、コミットする。**写すのは最初の 1 回だけ**で、`/memory/avatar/` があれば触らない。置き場や `PENELOPE_AVATAR` を後から替えても、写し直されない。
- UI に出す名前は `PENELOPE_AGENT_NAME`。無ければ `/memory/avatar/avatar.json` の名前。
- sandbox には何も mount しない。sdctl の描画の既定は、配置が `SDCTL_PARAMS` を書かなければ `/memory/avatar/sdctl-params.yaml` になる。

置き方は 2 つ。

- **image に入っているアバター**（`penelope`・`natsumi`・`myao`・`aki`）を使うなら、backend の `PENELOPE_AVATAR` に名前を書くだけでよい。`example/patches/statefulset.yaml` の avatar の部分（init container `avatar`、volume `avatars` とその mount、`PENELOPE_AVATARS_DIR`）を消す。
- **自分のアバター**を使うなら（`example/` の形）、`<名前>/` にアバターのディレクトリ（`avatar.json` と表情の画像、`appearance.yaml`・`sdctl-params.yaml`）を置いた volume を、**backend にだけ**読み取りで mount して `PENELOPE_AVATARS_DIR` で指し、`PENELOPE_AVATAR` をその名前にする。写したあとは mount を外してよい。

画像は ConfigMap の大きさの上限（1 MiB）を超えやすいので、置き方は次から選ぶ。

| 置き方 | やり方 |
| --- | --- |
| init で取る（`example/` の形） | public な git のリポジトリに置き、init container が `base/init/avatar.sh` で emptyDir に取る。Pod を作り直すたびに取り直す |
| PVC | アバター専用の PVC に `<名前>/` を置き、backend に読み取りで mount する。中身は一度だけ `kubectl cp` などで入れる |
| image を作る | `ghcr.io/yuanying/penelope-backend` を元に、`/app/avatars/<名前>/` を足した image を作る。mount は要らないが、版を上げるたびに作り直す |

## skill

既定の一覧に載る image の skill は共通のものだけである。絞るには、配置の sandbox の環境変数 `PENELOPE_IMAGE_SKILLS` に載せる名前をカンマ区切りで書く（例: `goals,self-portrait`）。空の値なら image の skill は載らない。image にない名前は runner がログに出して飛ばす。一覧から外した skill のファイルも image に残る。

`disable-model-invocation: true` の skill は、名前を設定に含めても一覧に載らない。既存の配置では sandbox の image の版を上げる前に、使うサービスの[コネクタの文書](#コネクタの文書)に skill のパスを書き足す。

init container `skills`（`base/init/skills.sh`）が置くオーナーの skill と、記憶の skill はこの設定では絞らない。同じ名前があれば、オーナー、記憶、image の順で先のものが一覧に載る（[docs/pod.md](../../docs/pod.md) の「volume」）。

- ConfigMap `penelope-skills` の `<名前>.SKILL.md` は `/skills/<名前>/SKILL.md` になる。
- `skills.list` の 1 行は `<git の URL> <枝> <skill>...` で、そのリポジトリの `skills/<skill>/` を写す。リポジトリは public であること（向け直しの前に、鍵なしで取る）。
- 取れなかった skill は飛ばして Pod は起動する。ログに出る（`kubectl -n penelope logs penelope-0 -c skills`）。

## Pi 拡張

オーナーの拡張を使う配置は、overlay で sandbox に読み取り専用の volume を追加し、`PENELOPE_OWNER_EXTENSIONS_DIR` でその mount 先（例 `/etc/penelope/extensions`）を指定する。見本は volume も環境変数も追加しない。オーナーの拡張は本人とサブエージェントのセッションが読む。本人のセッションは記憶の `/memory/extensions/` も読む。

拡張は runner のプロセス内で動く。配置が渡す拡張とその依存先は、エージェントが書き換えられない場所に置く。反映の時期、ログ、戻し方は [Pod の形の仕様「Pi 拡張」](../../docs/pod.md#pi-拡張) を参照。

## MCP サーバー（任意）

見本は MCP サーバーに接続しない。使う配置では、次のような `mcp.json` を overlay の ConfigMap に入れる。ファイルの書式と読み直しの時期は [Pod の形の仕様「配置の MCP サーバー」](../../docs/pod.md#配置の-mcp-サーバー) を参照。

```json
{
  "mcpServers": {
    "catalog": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${CATALOG_TOKEN}" },
      "description": "Search the catalog and read item details.",
      "exposure": "codemode",
      "toolExposure": { "delete_*": "hidden" }
    }
  }
}
```

1. ConfigMap を sandbox の `/etc/penelope/mcp` に読み取り専用で mount し、`sandbox/env` に `PENELOPE_MCP_CONFIG_FILE=/etc/penelope/mcp/mcp.json` を加える。
2. `sandbox/surrogates.env` の `CATALOG_TOKEN` にサロゲートを置く。`sentinel/sentinel.yaml` の `hosts` に `mcp.example.com` の 443 番を登録し、`credentials` に `place: bearer`、同じサロゲート、`source.file` を指定する。
3. 本物のアクセストークンは Secret から Sentinel にだけファイルで渡す。期限がある場合は配置が sandbox の外で更新し、更新がファイルに届くようにする。固定の `subPath` でファイルだけを mount しない。Sentinel は差し替えのたびにファイルを読み直す。
4. [コネクタの文書](#コネクタの文書) の `hosts` に `mcp.example.com` を入れ、本文に `catalog` の使い方と注意を書く。

この例の `hidden` は `delete_*` を codemode から隠すだけで、同じサロゲートを使った直接の HTTP 要求は止めない。

## コネクタの文書

`penelope-connectors` に置くのは、その配置だけのこと（ホスト、token の環境変数、ワークスペース、宛先）である。`slackctl`・`sdctl`・`a2a` などの道具の使い方は image の skill にある。

- サービスの使い方は、コネクタの本文から image の skill をパスで指す。Slack は `/opt/penelope/skills/slack/SKILL.md`、[GitHub](../../docs/sentinel-config.md#コネクタの文書) は `/opt/penelope/skills/github/SKILL.md`、X 検索は `/opt/penelope/skills/x-search/SKILL.md`、描画は `/opt/penelope/skills/sd-webui/SKILL.md`。
- 文書の `hosts` は `sentinel.yaml` の登録の `name` と同じにし、鍵を差し替える登録はどれかの文書の `hosts` に入れる（[docs/sentinel-config.md](../../docs/sentinel-config.md) の「コネクタの文書」）。
- `example/connectors/` にあるのは、Slack（`slack.md`）、A2A の相手（`agents.md`）、sd-webui（`sd-webui.md`）、X 検索（`x-search.md`）、モデル（`model.md`）、backend（`backend.md`。runner が使う。どの配置にも要る）。

## A2A

- **送る**（`example/` の形）: 相手のホストを `sentinel.yaml` に登録し、ServiceAccount `penelope` の token に差し替える。token は `patches/statefulset.yaml` が Sentinel にだけ projected で渡す（audience `a2a`）。audience は相手が求めるものにする。相手の側で、この ServiceAccount（`system:serviceaccount:<名前空間>:penelope`）を許す。
- **受ける**（見本には無い）: backend の `PENELOPE_A2A_*` を `penelope-backend-env` に書く（[docs/a2a.md](../../docs/a2a.md)・[docs/backend.md](../../docs/backend.md)）。`tokenreview` で確かめるなら、backend に API server の audience の token を projected で mount し、ServiceAccount `penelope` に `system:auth-delegator` を付ける。外から呼ぶ場合は、Ingress で `/.well-known/agent-card.json`（token なしの GET）と `/a2a`（JSON-RPC）を backend に届ける。

## 元のクラスタの外に置く

[ADR-0136](../../docs/adr/0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md) の配置契約。家・gated・A2A の相手・llm-proxy があるクラスタ（以下「元のクラスタ」）の外の、別の Kubernetes（1 台の k3s など。以下「外のクラスタ」）に住人を置く。`base/` と Pod の形は同じで、違いは overlay に置く。image も設定の読み方も変わらない。

### 身元と取り直し係

住人の身元は、元のクラスタの ServiceAccount のままにする。家の `agents`、gated の許可、A2A の相手の許可には、元のクラスタの ServiceAccount を載せる。外のクラスタの ServiceAccount の token は、gated・家・元のクラスタの TokenReview が認めないので使わない。

配置は外のクラスタに取り直し係を置き、元のクラスタの token を Secret に書かせる。取り直し係の image と CronJob は配置のリポジトリが持ち、この見本には無い。取り直し係が守ること:

- 元のクラスタの TokenRequest（`kubectl create token` と同じ API）で、住人の ServiceAccount の token を audience ごとに取る。
- 外のクラスタの 1 つの Secret（下の例では `penelope-origin-tokens`）に、次のキーで書く。置くのは配置が使うキーだけでよいが、下の patch の `items` が指すキーは必ず置く。無いキーを指すと Pod が起動しない。

  | キー | 中身 | 読むコンテナ | 使う所 |
  | --- | --- | --- | --- |
  | `gated` | gated の `--serviceaccount-audience` の token | receivers、Sentinel | 家の `token_file`、家と X 検索の `source.file` |
  | `a2a` | A2A の相手が求める audience の token | Sentinel | A2A の相手の `source.file` |
  | `kube` | 元のクラスタの API server の audience の token（audience を指定しない TokenRequest） | backend（TokenReview を使うとき）、Sentinel（元のクラスタの API を使うとき） | `PENELOPE_KUBERNETES_TOKEN_FILE`、元のクラスタの API server の `source.file` |
  | `ca.crt` | 元のクラスタの API server の CA | `kube` と同じ | `PENELOPE_KUBERNETES_CA_FILE`、`upstream_ca` |

- 取れなかったら、前の値を残す。空の値や書きかけの token を書かない。外のクラスタの token や期限の無い token に切り替えない。期限が切れれば、相手が断る。
- 書き直すときも `ca.crt` など取り直さないキーを消さない（CA を別の Secret か ConfigMap に置いてもよい）。CA は token と違い使うたびには読まない。backend は起動のときに、Sentinel は設定を読むときに読むので、CA を替えたら Pod を作り直す。
- 寿命（TokenRequest の `expirationSeconds`。最短 10 分）は短くし、寿命の半分を過ぎる前に取り直す。Secret の更新は、kubelet が同期するまでファイルに届かない。
- 権限は、元のクラスタでは住人の ServiceAccount 1 つの `serviceaccounts/token` の `create` だけ（`resourceNames` で絞る）。外のクラスタでは、書く Secret 1 つの更新だけ。
- 取り直し係が元のクラスタに出す資格は、外のクラスタの別の Secret に置き、住人の Pod には mount しない。
- Secret は、住人の Pod を最初に起動する前に作る。Secret が無いと Pod は起動しない。いちど作れば、元のクラスタが落ちている間も、Pod は期限切れの token のまま起動する。

### Secret の mount

base と見本の projected の volume を、同じ名前の Secret の volume に差し替えるか、使わないなら消す。外のクラスタの projected token を残さない。mount の場所が変わらないので、`sentinel.yaml` と `receivers/config.json` のパスはそのまま使える。kustomize の patch では、`projected: null` で projected を消し、`$patch: delete` で volume と mount を消す。この patch は `house/statefulset.yaml` と `patches/statefulset.yaml` の後に置く。

次の例は、家を有効にし、A2A で送り、A2A の送り手を TokenReview で確かめ、Sentinel には元のクラスタの API を使わせない配置である。

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: penelope
spec:
  template:
    spec:
      containers:
      - name: backend
        volumeMounts:
        - name: origin-kube
          mountPath: /run/secrets/penelope-origin
          readOnly: true
      - name: sentinel
        volumeMounts:
        - mountPath: /run/secrets/penelope-sentinel/kube
          $patch: delete
      volumes:
      - name: kube-token
        $patch: delete
      - name: origin-kube
        secret:
          secretName: penelope-origin-tokens
          defaultMode: 0444
          items:
          - key: kube
            path: token
          - key: ca.crt
            path: ca.crt
      - name: house-token
        projected: null
        secret:
          secretName: penelope-origin-tokens
          defaultMode: 0444
          items:
          - key: gated
            path: token
      - name: a2a-token
        projected: null
        secret:
          secretName: penelope-origin-tokens
          defaultMode: 0444
          items:
          - key: a2a
            path: token
```

- `kube-token` は base が Sentinel に mount している。Sentinel に元のクラスタの API を使わせるなら、消す代わりに `house-token` と同じ形で差し替え、`items` に `kube` と `ca.crt` を置く（下の「元のクラスタの API server」）。
- `origin-kube` は backend の TokenReview のためのもので、TokenReview を使わない配置では置かない。
- `house-token` は家を有効にした配置だけ、`a2a-token` は A2A で送る配置だけに置く。
- `example/` を写したなら、`x-search-token` も差し替える（キー `gated`）か、X 検索を使わないなら外す。そのままでは外のクラスタの projected token が Sentinel に残る。
- `items` でキーを選んでも更新は届く。ファイルを `subPath` で mount すると届かないので、使わない。
- 3 か所はどれも token のファイルを使うたびに読み直す。Sentinel は鍵の出どころを差し替えのたびに、receivers の家のプラグインは `sync` のたびに、backend は TokenReview で尋ねるたびに読む。取り直しに合わせて Pod を作り直す必要はない。

### 元のクラスタの API server

- A2A やたんすの贈り物（`PENELOPE_WARDROBE_GIFT_SENDERS`）の送り手を TokenReview で確かめるなら、`penelope-backend-env` に尋ねる先を書く。外のクラスタの `KUBERNETES_SERVICE_HOST` は外のクラスタの API server を指すので、省かない。元のクラスタで住人の ServiceAccount に `system:auth-delegator` を付けるのは、上の「A2A」と同じである。

  ```sh
  PENELOPE_KUBERNETES_URL=https://kube.example.com:6443
  PENELOPE_KUBERNETES_TOKEN_FILE=/run/secrets/penelope-origin/token
  PENELOPE_KUBERNETES_CA_FILE=/run/secrets/penelope-origin/ca.crt
  ```

- 住人に元のクラスタの API を使わせるなら（下の「見本に無いもの」）、`sentinel.yaml` には `kubernetes.default.svc` ではなく、元のクラスタの API server のホストを登録する。外のクラスタの中の `kubernetes.default.svc` は、外のクラスタの API server を指す。鍵は `/run/secrets/penelope-sentinel/kube/token`、`upstream_ca` は同じ場所の `ca.crt` のままでよい。sandbox の kubeconfig もそのホストを指す。

### モデルと入口

- 元のクラスタの llm-proxy をモデルの要求に使わない。元のクラスタが落ちると、住人の頭も止まるためである。外のクラスタに自分の llm-proxy を置くか、[Claude bridge](#claude-bridge任意) のように Sentinel から上流へ直接出る。どちらも `models.json` と `sentinel.yaml` の登録だけで済む。
- 個人のページと webhook は、元のクラスタの Ingress から外の機械へ通してよい（たとえば、外の機械を指す Service を Ingress の行き先にする）。公開の URL、証明書、GitHub の OAuth の callback はそのまま使える。元のクラスタが落ちている間は届かない。
- A2A、Alertmanager の webhook、家との同期は、家の中の網で届く。外へ新しく公開しない。ただし Agent Card が示す送り先は `PENELOPE_PUBLIC_URL` の `/a2a/` なので、送り手はそのホスト名へ送る。家の中の網で届かせるなら、家の中の名前解決でそのホスト名を外の機械へ向けるか、A2A も元のクラスタの Ingress を通す。
- 回線が落ちている間に Pod を作り直すことがあるなら、init container `avatar` は `/memory/avatar/` に写し終えたら外す。`avatar` は取れないと Pod を起動させない（`skills` は飛ばして起動する）。
- 外の機械と外のクラスタの見張りは、配置が持つ。

### 元のクラスタや家に届かない間

- 家に届かない間、`reply`・`dm`・`react` は失敗か未確認を返す。ターンと待ち行列は止まらない。Slack の出来事には `slackctl post` で答えられる。
- receivers の家のプラグインは試し直し続け、家が戻ればつなぎ直す。Slack などほかのプラグインは止まらない。
- 個人のページも家も届かない。[コンソール](../../docs/console.md)を有効にした配置では、外のクラスタで backend のコンテナに `kubectl exec` できれば、コンソールから話しかけ、`/wake` で眠っている住人を起こせる。コンソールが無ければ起こせない。止まっている住人は再開できない（再開は家からだけ）。住人を止めるには、外のクラスタで StatefulSet を 0 にする。
- backend の TokenReview は元のクラスタの API server に尋ねるので、元のクラスタが落ちている間は、TokenReview で確かめる A2A とたんすの贈り物を `503` で断る。

## volume と持ち主

4 つのコンテナは UID が違う（[docs/pod.md](../../docs/pod.md) の「コンテナ」）。共有する volume は、Pod の `supplementalGroups` のグループ 2000 に置き、setgid のディレクトリにする。`fsGroup` は使わない。kubelet が PVC の中身を丸ごとグループに開けてしまい、backend の SQLite と sandbox の HOME を 0700 に保てないためである。

init container `volumes`（`base/init/volumes.sh`）が、無いディレクトリだけを持ち主と権限を付けて作る。あるものは触らない。ほかから写した中身を置くときは、同じ持ち主と権限にする。

| 場所 | 持ち主 | 権限 |
| --- | --- | --- |
| `penelope` の `home/` | 1000:1000 | 0700 |
| `penelope` の `backend/` | 1001:1001 | 0700 |
| `penelope` の `sources/` | 1001:2000 | 2770 |
| `penelope-memory` の `memory/` | 1000:2000 | 2770。backend もグループで書く（`/memory/avatar/` を写すため） |
| `penelope-memory` の `memory/.git` | 1001:2000 | 2770 |

init container `redirect` は NET_ADMIN で iptables（nft）の規則を張る。ノードが nftables を使えることが要る。

## コンソール（任意）

見本では[コンソール](../../docs/console.md)を無効にしている。有効にするには overlay で次の patch を StatefulSet に当てる。
socket 用の `emptyDir` は backend だけに mount する。取り込み口や sandbox 向けの口の volume は使わない。
この Pod で `exec` できる人は本体に話しかけ、思考とツールの結果も読める。配置の RBAC でオーナーだけに限る。

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: penelope
spec:
  template:
    spec:
      volumes:
      - name: console
        emptyDir: {}
      containers:
      - name: backend
        env:
        - name: PENELOPE_CONSOLE_SOCKET
          value: /run/penelope/console/backend.sock
        volumeMounts:
        - name: console
          mountPath: /run/penelope/console
```

## 期限付きの許可（任意）

既定では無効である。[期限付きの許可](../../docs/access.md)を使うには、見本の `kustomization.yaml` の `components` に
`../components/access` を加える。上のコンソールの patch も含むので、二重に当てない。

- [StatefulSet の patch](components/access/statefulset.yaml) の `PENELOPE_ACCESS_AGENT`（見本は `iris`）を、オーナーの手元の道具が知っている住人の名前に替える。Pod の `exec` はオーナーだけに許し、住人自身の身元にも許さない。
- [コネクタの文書](components/access/access.md) の対象名、頼み方、backend のホストを配置に合わせる。この文書が image の skill `access` を指す。skill は `house` と同じく、`PENELOPE_IMAGE_SKILLS` にかかわらず既定の一覧には出ない。
- 使い捨ての鍵は sandbox だけが mount する 1 MiB のメモリ上の `emptyDir` に置く。swap があるノードでは kubelet が `noswap` で mount できることを確かめる。Pod を作り直すと鍵は消える。コンソールの socket は別の `emptyDir` に置き、backend だけに見せる。

## 最初の起動と確かめ方

1. 上の Secret を作り、`kubectl apply -k <overlay>` で入れる。
2. Pod が `Running` で 4 つとも Ready になるのを待つ: `kubectl -n penelope get pod penelope-0 -w`。
3. init container の記録を見る:
   - `kubectl -n penelope logs penelope-0 -c volumes` — 置き場の持ち主と権限
   - `kubectl -n penelope logs penelope-0 -c redirect` — 張った規則
   - `kubectl -n penelope logs penelope-0 -c skills`・`-c avatar` — 取った skill とアバター
4. Sentinel の記録（1 通信 1 行の JSON）で、モデルの API が `open` になっていることを見る: `kubectl -n penelope logs penelope-0 -c sentinel | grep api.openai.com`。
5. sandbox から外へ出られることを見る: `kubectl -n penelope exec penelope-0 -c sandbox -- curl -sI https://github.com`。
6. 公開の URL を開き、GitHub でログインして話しかける。返事が来れば、`/memory` にコミットが積まれる: `kubectl -n penelope exec penelope-0 -c sandbox -- git -C /memory log --oneline -3`。
7. Slack を使うなら、receivers の起動の 1 行（`receivers: listening on ...; connections: slack ...`）を見て、bot を入れたチャンネルで話しかける。

設定の誤りがあると、そのコンテナが起動せずに理由を 1 行書いて終わる（backend・receivers は終了コード 2、Sentinel は標準エラー）。`kubectl -n penelope logs penelope-0 -c <コンテナ> --previous` で見る。

## backup

`components/backup/` の CronJob は 15 分ごとに、Pod を止めずに 2 つの PVC を写す必要があるか確かめる。判定には、[metrics](../../docs/backend.md#metrics) の `penelope_sleep_last_completed_timestamp_seconds` と、最後に成功した backup の開始時刻を使う。

- 眠りの 4 段が済んだ時刻が前回の backup の開始より新しければ写す。backup がまだ無いか、前回の開始から 24 時間以上たっていれば、眠りの有無や metrics を読めるかどうかに関係なく写す。
- component は backend の `PENELOPE_METRICS_LISTEN` を `[::]:9100` に設定する。CronJob はクラスタ内の Service `penelope-metrics` の `GET /metrics` を読む。Service は Ingress に載せない。metrics 未対応の backend image では 24 時間の条件だけで動く。
- 時刻は完成した backup のディレクトリ名から読む。作業中・失敗した `.partial` は数えない。開始時刻を使うため、backup の途中で眠りが済んだ場合は次の回で写す。

- backend の SQLite は、そのまま写すと書きかけや WAL の分を落とし得るので、SQLite の online backup（`sqlite3` の `.backup` と同じ仕組み）で整合したコピーを取る（`sqlite-backup.mjs`。backend の image の Node で動く）。
- `penelope` は SQLite の本体と作り直せるキャッシュ（`~/.cache`・`~/go/pkg/mod`・`~/.npm`・`node_modules`・`~/.kube/cache`）を除いて tar に、`penelope-memory` はそのまま tar にする。持ち主と権限は数値のまま残る。
- 置き場は `<UTC の開始時刻>/`（`backend.sqlite`・`state.tar.gz`・`memory.tar.gz`）で、14 日分を残す（`KEEP_DAYS`）。
- 置き場の volume は、見本では同じクラスタの PVC `penelope-backup` である。同じストレージの故障では一緒に失うので、patch で NFS などの別の場所に向ける。
- PVC は ReadWriteOnce なので、Job は agent の Pod と同じノードで動く。Pod を止めている間は Pending のまま期限で終わる。

手で取るとき（版を上げる前など）は、実行中の backup がないことを確かめてから `FORCE_BACKUP=1` を渡す。

```sh
kubectl -n penelope create job --from=cronjob/penelope-backup penelope-backup-manual --dry-run=client -o yaml |
  kubectl set env --local -f - --containers=select-backup FORCE_BACKUP=1 -o yaml |
  kubectl -n penelope create -f -
kubectl -n penelope wait --for=condition=complete job/penelope-backup-manual --timeout=1h
```

restore は Pod を止めてから行う。

1. `kubectl -n penelope scale statefulset/penelope --replicas=0`
2. 2 つの PVC と backup の置き場を mount した root の Pod を立て、`penelope` に `state.tar.gz`、`penelope-memory` に `memory.tar.gz` を `tar --numeric-owner -xzf` で戻す。
3. `backend.sqlite` を `penelope` の `backend/backend.sqlite` に置き、同じ場所の `backend.sqlite-wal`・`backend.sqlite-shm` を消す。持ち主は 1001:1001、権限は 0600。
4. その Pod を消して `kubectl -n penelope scale statefulset/penelope --replicas=1`。

## 版の上げ方

1. 上げる版の Release の説明と、`base/` の差分を読む（`git diff vA.B.C vX.Y.Z -- deploy/kubernetes/`）。overlay が渡すものが増えていれば足す。
2. **backend の SQLite の migration は一方通行である**（[docs/backend.md](../../docs/backend.md) の「状態」。backend は自分より新しい版のファイルを開かない）。migration のある版に上げる前に、手で backup を取る（上の「backup」）。戻すときは、その backup の SQLite ごと戻す。
3. overlay の `images` の 4 つを同じ版にし、`base/` を版で指しているならその `ref` も同じ版にする。
4. `kubectl kustomize <overlay>` で組めることを確かめ、`kubectl apply -k <overlay>` で入れる。StatefulSet が Pod を作り直す。
5. 「最初の起動と確かめ方」の 2〜6 を見る。

この見本の版（`example` の image、`base` の `distroless-iptables` など）は Renovate が上げるが、`deploy/` だけの変更は週次の release を出さない。次の release に乗る。

## arm64 ノード 1 台の k3s に置く

penelope は amd64 と arm64 の両方の image を出している。Jetson でも amd64 と同じ tag を使える。[元のクラスタの外に置く](#元のクラスタの外に置く)ときは、身元と入口の設定に加え、ノードに合わせて overlay を変える。

- カーネルに `xt_owner` や `nft_redir` が無く、[`redirect.sh`](base/init/redirect.sh) が規則を張れないと、Pod は init で止まる。`redirect` を省かず、[Pod の形の仕様「網」](../../docs/pod.md#網)を満たす規則に差し替える。たとえば nft の `meta skuid` で UID を選び、DNAT で Sentinel へ送る。
- `xt_physdev` や `NFLOG` が無いと、k3s の kube-router が NetworkPolicy の規則を張れないことがある。NetworkPolicy に頼らず、sandbox の外向きの TCP と DNS は Sentinel に通し、外からの呼び出しは受け口で認証する。たとえば backend は A2A の送り手を gated の署名か ServiceAccount の token（TokenReview）で確かめる。
- StorageClass が無ければ、PVC `penelope` と `penelope-memory` に 1 つずつ、ホストの別々のディレクトリを指す `hostPath` の PV を作る。各 PV の `claimRef` に PVC の名前空間と名前を書いて予約する。HOME は `penelope` の `home/` に置ける。
- GPU を使うなら、Pod に `runtimeClassName: nvidia` を指定する。環境変数 `NVIDIA_VISIBLE_DEVICES=all` は sandbox にだけ渡す。NVIDIA Container Toolkit は、この変数が無いほかのコンテナには GPU を見せない。
- NFS を使わないなら、[backup](#backup) の CronJob の書き先をホストの別のディレクトリに替えられる。同じディスクの故障には備えられない。配置で使っている `rsync` の image が amd64 だけなら、backend の image の `tar` で写せる。

## 見本に無いもの

- クラスタの API を使わせること。使うなら、ServiceAccount `penelope` に RBAC を付け、`kubernetes.default.svc` を `sentinel.yaml` に登録し（鍵は `/run/secrets/penelope-sentinel/kube/token`、`upstream_ca` は同じ場所の `ca.crt`）、サロゲートを持つ kubeconfig を sandbox に置いて `KUBECONFIG` で指す。
- Alertmanager・GitHub の webhook。使うなら、`receivers/config.json` に足し、Ingress に `/v1/webhooks/` → Service の `webhooks` を足す。
- Sentinel の既定を `passthrough` 以外にすること（[ADR-0003](../../docs/adr/0003-all-egress-through-the-sentinel-passthrough-by-default.md)）。
