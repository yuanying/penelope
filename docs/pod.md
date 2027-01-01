# Pod の形の仕様

1 つの Pod に並ぶ 4 つのコンテナと、その UID・volume・網の向け直しを決める。sandbox の image と、配置のリポジトリの manifest は、これに合わせる。
方針は [ADR-0001](adr/0001-one-pod-with-pi-inside-the-sandbox.md)・[ADR-0002](adr/0002-one-intake-and-a-runner-that-pulls-events.md)・[ADR-0003](adr/0003-all-egress-through-the-sentinel-passthrough-by-default.md)・[ADR-0004](adr/0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)・[ADR-0006](adr/0006-memory-kept-compatible-without-checks-committed-outside.md)・[ADR-0011](adr/0011-a-full-dev-image-and-a-generic-user-home.md)・[ADR-0013](adr/0013-event-contents-in-sources-and-summaries-in-turns.md)・[ADR-0014](adr/0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)・[ADR-0020](adr/0020-connectors-with-a-usage-document-listed-in-the-prompt.md)・[ADR-0021](adr/0021-her-own-ssh-key-in-home-for-the-vms-she-makes.md)・[ADR-0035](adr/0035-tool-usage-and-shared-skills-as-image-skills.md) にある。

「未決」と書いた点は、実装の作業単位が決めて、この文書を直す。

## コンテナ

| コンテナ | UID | 持つもの |
| --- | --- | --- |
| sandbox | 1000（ユーザー `agent`、HOME `/home/agent`） | runner と Pi、開発の道具。サロゲートだけ |
| backend | 1001 | 取り込み口と待ち行列、sandbox 向けの口、UI 向けの API |
| Sentinel | 65532（distroless の `nonroot`） | 透過の受け口、本物の鍵、CA の鍵 |
| receivers | 1002 | 受信のプラグイン、受信の鍵（[receivers.md](receivers.md)） |

- 4 つとも別の UID にする。網の向け直しは sandbox の UID で選ぶので（下の「網」）、ほかのコンテナが同じ UID だと、その外向きまで Sentinel へ向け直される。
- sandbox では PID 1 の `tini` が runner に終了シグナルを渡し、道具の中断で親を失ったプロセスを回収する。
- backend と receivers の image は、ユーザーを作らず数値の UID と GID で動く。

## volume

| volume | sandbox | backend | Sentinel | receivers |
| --- | --- | --- | --- | --- |
| `/memory` の作業ツリー（永続） | 読み書き | 読み書き | — | — |
| `/memory/.git`（同じ永続の場所） | 読み取りで重ねる | 読み書き | — | — |
| `/home/agent`（永続） | 読み書き | — | — | — |
| backend の SQLite と、作ったものの写し・たんすとポーズの案の見本（永続、既定では同じ場所。[backend.md](backend.md)） | — | 読み書き | — | — |
| `/sources`（永続） | 読み取り | 読み書き | — | — |
| 取り込み口の socket（emptyDir） | — | 読み書き | — | 読み書き |
| backend の sandbox 向けの口の socket（emptyDir） | — | 読み書き | 読み書き | — |
| コンソールの口の socket（emptyDir、コンソールを有効にした配置のみ） | — | 読み書き | — | — |
| 期限付きの `ssh` の秘密鍵の置き場 `/run/penelope/access`（`medium: Memory` の emptyDir、[有効にした配置](access.md#有効にする)のみ） | 読み書き | — | — | — |
| 鍵の Secret・CA の鍵 | — | — | 読み取り | — |
| Sentinel の CA の公開の証明書（`/etc/penelope/ca/`） | 読み取り | — | — | — |
| ServiceAccount の token（projected、元のクラスタの外では Secret。下の「ServiceAccount の token」） | — | 読み取り | 読み取り | 読み取り（家を有効にした配置のみ） |
| 受信の鍵の Secret | — | — | — | 読み取り |
| Signal の送り口の socket（emptyDir、Signal のプラグインを使う配置だけ。[receivers.md](receivers.md) の「Signal のプラグイン」） | — | — | 読み書き | 読み書き |
| オーナーの skill（例 `/skills`、配置が置く） | 読み取り | — | — | — |
| オーナーの Pi 拡張（例 `/etc/penelope/extensions`、任意） | 読み取り | — | — | — |
| コネクタの文書（`/etc/penelope/connectors/`、配置が置く） | 読み取り | — | — | — |
| 配置の MCP サーバーの設定（例 `/etc/penelope/mcp/mcp.json`、任意） | 読み取り | — | — | — |
| 配置のアバターの置き場（`PENELOPE_AVATARS_DIR`、任意） | — | 読み取り | — | — |

- Pi のディレクトリ（設定・認証・モデル・skill）とセッションの記録は HOME の下に置く（`/home/agent/.pi/agent/`、セッションは `/home/agent/.pi/agent/sessions/main/`、サブエージェントの記録とセッションは `/home/agent/.pi/agent/sessions/agents/`）。別の volume にはしない。HOME が永続なので足りる。
- skill は `<名前>/SKILL.md` の並びで、runner は次の 3 か所から並べて読む。同じ名前が 2 か所以上にあれば、この表の上の方が一覧に載る（[ADR-0035](adr/0035-tool-usage-and-shared-skills-as-image-skills.md)）。場所が無ければ、そこの skill は無い。

| 順 | 置き場所 | 持ち主 |
| --- | --- | --- |
| 1 | `PENELOPE_OWNER_SKILLS_DIR` が指す場所（オーナーの skill）。読み取りで mount するので、エージェントは書き換えられない。設定が無ければ無い | 配置 |
| 2 | 記憶の `skills/` | エージェント |
| 3 | `/opt/penelope/skills/`（sandbox の image の中。リポジトリの `packages/runner/image/skills/`）。配置は `PENELOPE_IMAGE_SKILLS` で一覧に載せるものを選べる | このリポジトリ |

- image に skill を足すときは、共通のものには印を付けず、特定のサービスや接続が要るものには `disable-model-invocation: true` を付ける。使う配置はコネクタの文書から `/opt/penelope/skills/slack/SKILL.md` のようにパスで指す。
- sandbox の `PENELOPE_IMAGE_SKILLS` が未設定なら、印のない image の skill がすべて一覧の対象になる。設定する場合は `goals,self-portrait` のように名前（`SKILL.md` が入っているディレクトリ名）をカンマで区切る。名前の前後の空白と空の項目は無視し、空の値なら image の skill を 1 つも載せない。image にない名前は runner のログに出して飛ばす。
- 印のある skill は、名前を設定に含めてもプロンプトの一覧には出ない。
- この選択は本人・サブエージェントのセッションに適用し、拡張の読み直し後も保つ。照合係・整理係は skill を読み込まない。オーナーと記憶の skill は絞らない。一覧に載らない skill も image の中に残り、ファイルは読める（[ADR-0042](adr/0042-select-image-skills-per-deployment.md)）。
- image の skill は、image の道具の使い方（`slack`・`signal`・`sd-webui`・`a2a`・`github`・`x-search`・`wardrobe` など）と、どの配置にも同じ skill（`self-portrait`・`goals`）である。配置の値は持たず、それは配置のコネクタの文書にある。image の skill とコネクタは名前で突き合わせない。
- コネクタの文書は `<名前>.md` の並びで、runner は `PENELOPE_CONNECTORS_DIR` が指す場所から読み、一覧をシステムプロンプトに出す（[sentinel-config.md](sentinel-config.md) の「コネクタの文書」）。未設定なら `/etc/penelope/connectors` を読む。読み取り専用で mount する。ディレクトリが無ければ、runner は一覧を出さずに起動する。
- 自分で作った VM への ssh の鍵は、エージェントが HOME に自分で作る（[ADR-0021](adr/0021-her-own-ssh-key-in-home-for-the-vms-she-makes.md)）。配置は ssh の鍵も ssh-agent も置かない。ssh の接続は、ほかの外向きと同じく Sentinel へ向け直され、既定の扱いに従う。
- オーナーのノードに入る ssh の鍵は、期限付きの許可の申請ごとに CLI `access` が作り、メモリの上の `/run/penelope/access` にだけ置く（[ADR-0138](adr/0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md)）。HOME には置かない（[access.md の「秘密鍵の置き場」](access.md#秘密鍵の置き場)）。
- `kube` の申請にこの置き場は要らない。token を受け取る Secret は Sentinel にだけ mount する。
- `/memory` の `.git` は sandbox からは読むだけである。backend がターンの終わりにコミットする（[ADR-0006](adr/0006-memory-kept-compatible-without-checks-committed-outside.md)）。
- runner はコミットの依頼の直前に、作業ツリーのうち共有グループに属して sandbox ユーザーが所有する通常ファイルに `g+rw`、ディレクトリに `g+rwx` を補う。元の権限（set-group-ID を含む）は保つ。共有グループは作業ツリーのルートのグループとする。`.git` は走査せず、シンボリックリンクはたどらない。外に同じファイルがあるか分からないハードリンクのファイルも変更しない（[ADR-0061](adr/0061-share-memory-worktree-access-before-turn-commits.md)）。
- `/sources` を書くのは backend だけ（[events.md](events.md)）。receivers は mount しない。
- 取り込み口の socket は sandbox に mount しない。送れるのは socket が見えるコンテナだけである（[ADR-0002](adr/0002-one-intake-and-a-runner-that-pulls-events.md)）。
- Sentinel の管理口（backend が承認待ちを読む口。[ADR-0005](adr/0005-approvals-held-by-the-sentinel-answered-in-the-web-ui.md)）は、承認とともに足す。まだ無い。足すときは Unix socket で待ち受け、その socket を sandbox に mount しない。
- コンソールの口の socket（[console.md](console.md)）は、backend だけが mount する。取り込み口と sandbox 向けの口の volume とは分ける。オーナーは backend のコンテナに `kubectl exec` で入って、この socket につなぐ。backend のルートのファイルシステムは読み取り専用なので、socket を置く場所に volume が要る。backend はこの socket を自分の UID だけが読み書きできる mode で作る（[ADR-0137](adr/0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)）。
- backend の sandbox 向けの口の socket は、backend と Sentinel だけが mount する。Sentinel は backend の登録の `upstream` でこの socket につなぐ（[sentinel-config.md](sentinel-config.md) の「上流」）。
- コンテナの UID が違うので、配置は共有する volume を 1 つのグループに置く。そのグループを Pod の `supplementalGroups` で全コンテナに与え、共有するディレクトリを set-group-ID にする。`fsGroup` は使わない。kubelet が volume の中身を丸ごとそのグループに開け、backend の SQLite と sandbox の HOME を持ち主だけのものに保てないためである。持ち主と権限は init container が付ける（見本は [deploy/kubernetes/](../deploy/kubernetes/README.md) の「volume と持ち主」）。backend は sandbox が書いた `/memory` の作業ツリーを読み、`/memory/.git`・SQLite・`/sources` を書く。sandbox は `/sources` を読む。ほかのコンテナと共有する socket（取り込み口と sandbox 向けの口）は、backend が誰でも書ける mode で作るので、見えるかどうかは mount だけで決まる。コンソールの口の socket は共有しないので、backend の UID だけが読み書きできる mode で作る。

### A2A の宛先

[ADR-0048](adr/0048-ask-agents-by-name-and-wait-in-a-background-job.md) の `ask-agent` は、`PENELOPE_CONNECTORS_DIR`（未設定なら `/etc/penelope/connectors`）の `.md` 文書の YAML frontmatter にある `a2a` の一覧を読む。通常の frontmatter と Markdown 本文はそのまま残す。

```yaml
a2a:
  - name: helper
    label: ヘルパー
    url: https://helper.agents.example.com/
    token: HELPER_AGENT_TOKEN
```

- `name` は英数字から始まる 64 文字以内の英数字・`_`・`-`、`label` は 100 文字以内の空でない表示名。大小文字を区別して、どちらかに完全一致する項目を 1 件だけ選ぶ。文書をまたいでも、別々の項目が同じ名前・表示名に一致してはならない。
- `url` は Agent Card を見つけるための HTTP(S) のルート URL。`token` は Bearer サロゲートを渡す環境変数の**名前**であり、値は文書に書かない。URL のホストとサロゲートの組を Sentinel に登録する。
- 一意に選べない、選んだ項目に欠けがある、または設定が読めないときは送らない。認証が通らなくても別の宛先や認証は試さない。使い方は [sandbox 向けの口の仕様](sandbox-api.md#ask-agent) を参照。
- `wardrobe add --to` と `wardrobe list --of` も同じ一覧から宛先を選び、同じ `url` の下の服を足す口へ同じサロゲートで送る（[wardrobe.md の「贈る」](wardrobe.md#贈る)・[「相手のたんすを見る」](wardrobe.md#相手のたんすを見る)）。登録を足す必要はない。

## sandbox の CLI

`house`・`wardrobe`・`ask-agent`・`x-search` の実装は `packages/sandbox-tools/src/` にある。image は同じ package の `bin/` にある起動スクリプトを `/usr/local/bin/` に置く。`slackctl` と `avatar` はそれぞれの package の `bin/` に置く。CLI の使い方は image の skill にある。

`penelope-memory-eval` は runner の設定・Pi セッション・夜の道具を使って記憶を評価するので、runner に置く。

### 家にいる相手の様子

`house status` と `house enter` は、部屋にいるエージェントの[いまの服の名前](house/agents.md#居場所を見て移動する)も表示する。コマンドの出力は通常のツール結果として残る。

部屋や外出先の発言、リアクション、入退室、着替えが届くと、[同じ場所にいる相手の様子](house/agents.md#配送に添えるいまの様子)が分かる。たとえば、話した人のほかに、誰が何を着ていて、どんな気分か、誰が寝ているかが分かる。人には本人が付けた眠り、起床予定、一言がある。自分自身は含まない。

この写しは[モデルに送る要求](events.md#要求にだけ添える情報)にだけあり、セッションや `/sources` を読み返しても出てこない。着替えたこと自体は出来事として残る。着替えだけでターンは始まらない。

### X 検索

`x-search` は、配置が設定したモデルのプロキシに質問を送り、Grok の X 検索から得た抜粋・投稿 URL と、HOME に保存した応答へのパスを返す（[ADR-0116](adr/0116-keep-x-search-as-a-standalone-sandbox-command.md)）。`X_SEARCH_URL` はプロキシの HTTPS のオリジン（ローカルでの確認には loopback の HTTP も可）、`X_SEARCH_MODEL` はモデル ID、`X_SEARCH_TOKEN` は Bearer サロゲートである。Sentinel は登録したプロキシに送るときだけサロゲートを配置の資格情報に差し替える。配置ごとの値はコネクタの設定と文書に置く。

## Pi 拡張

本人のセッションとサブエージェントには、Pi の基本ツールに加えて `codemode` がある。JavaScript から既存のツールを呼び、結果を絞って返せる。`reply` と `reply_to_agent` はこれまでどおり本人のセッションだけにあり、モデルが直接呼ぶ。夜の照合係・整理係と記憶評価には `codemode` を渡さない。`tool_search` は読み込まない（[ADR-0062](adr/0062-add-codemode-to-main-and-sub-agent-sessions.md)）。

Pi はシステムプロンプトの `model` 節に、そのターンのモデル名と提供元を書く。`codemode` のスクリプトでは `await api("read")` のようにツールの使い方を調べられる。拡張が `codemode` 専用のツールを加えると、システムプロンプトの `codemode` 節にその名前が出る。モデルが直接呼べるツールはここに重ねて載せないため、標準の構成ではこの節は出ない。

配置が別に用意した [Claude bridge](../deploy/kubernetes/README.md#claude-bridge任意) は専用の置き場から読む。bridge 内の MCP は Pi が許した道具を Claude Code に渡すためだけに使い、Pi の外部 MCP の読み込みや夜の道具は増やさない。

### 配置の MCP サーバー

[ADR-0130](adr/0130-expose-deployment-mcp-servers-through-codemode.md) の接続先は、配置が sandbox に読み取り専用で置くファイル 1 つで指定する。`PENELOPE_MCP_CONFIG_FILE` にその絶対パス（例 `/etc/penelope/mcp/mcp.json`）を設定する。HOME など住人が書き換えられる場所は指定しない。未設定か空なら MCP 拡張を読み込まない。

runner は本人（夜の振り返りを含む）とサブエージェントのセッションを開くときに設定を読む。本人の拡張を読み直すときも同じである。このファイルだけの変更は監視しない。夜の照合係・整理係と記憶評価では読まない。

使えるのは Pi の `mcp.json` の次の範囲である。最上位は `mcpServers` だけを持つ JSON オブジェクトとする。`mcpServers` のキーはサーバー名（半角英数字・`_`・`-` の 1 文字以上）、値は次のオブジェクトである。

| 欄 | 必須 | 中身 |
| --- | --- | --- |
| `url` | ○ | Streamable HTTP の接続先。利用者名・パスワードを含まない HTTPS URL。鍵を URL に書かない |
| `headers` | ○ | `{"Authorization": "Bearer ${EXAMPLE_TOKEN}"}` の形だけ。`${…}` はサロゲートを持つ環境変数 1 つの参照。値の直書きやコマンド実行は不可 |
| `description` | ○ | サーバーが何を提供するかを表す空でない 1 行 |
| `exposure` | | 道具の既定の扱い。`codemode`（省略時）か `hidden` |
| `toolExposure` | | サーバーが返す道具名ごとに `codemode` か `hidden` を指定するオブジェクト。完全一致を優先し、次に `*` が任意の文字列に当たるパターンを記載順に照らし、最初の一致を使う |

- runner は Pi の `createMcpExtension` に `loadConfig` を指定し、検査済みの設定だけを返す。`~/.pi/agent/mcp.json` も作業ディレクトリの `.pi/mcp.json` も読まない。Pi はファイルとは別に `getMcpServers()` の登録も取り込むため、MCP 拡張には開始時も登録の変更時も空の登録一覧を見せる。
- パスが相対パス、ファイルが読めない、JSON や `mcpServers` の形が誤っている場合は、MCP なしで続ける。
- 必須欄の欠落、表にない欄（`command`・`oauth`・`auth` など）、不正な値（`direct`・`deferred` など）、サロゲートの環境変数の未設定・空があれば、そのサーバーだけを接続前に外す。サーバー名が不正ならその登録を、`-` を `_` に替えると同じ名前になる場合は後の登録を外す。
- Pi はセッション開始時に裏で接続する。`codemode` に道具を出すサーバーは、接続中も `codemode` 節に名前空間（例 `mcp__catalog`）と説明が出る。接続失敗時は `mcp_servers` 節に出ることがある。住人は `await api("catalog")` で道具を調べ、たとえば `await tools.mcp__catalog__search({ query: "..." })` で呼ぶ。
- サーバーがリソースを提供する場合、Pi の一覧・読み取り用の道具もサーバーの `exposure` に従う。`toolExposure` はリソースを隠さない。
- 設定・接続・認証の失敗はセッションを止めず、runner が対象と理由を sandbox のログに書く。ヘッダ、鍵、サロゲートの値、サーバーの応答本文はログに写さない。別の設定や Pi のサインインには切り替えない。

#### 家の MCP を使う

[家の道具](house/mcp.md)を使う配置は、`mcpServers` に家を 1 件加える。家の CLI と同じ HTTPS オリジン、`HOUSE_TOKEN` のサロゲート、Sentinel の登録を使う。上流ごとの登録や鍵は要らない。

```json
{
	"mcpServers": {
		"house": {
			"url": "https://house.example.com/v1/agent/mcp",
			"headers": { "Authorization": "Bearer ${HOUSE_TOKEN}" },
			"description": "House tools work only in the listed rooms. Results can be large. Filter them in codemode, or ask a sub-agent to read them and return only a summary."
		}
	}
}
```

家のコネクタの文書にも、使える部屋と大きな結果の扱いを英語で書く。[家の設定例](house/config.md#入室の許可と家の道具)なら、`await api("house")` でどこからでも道具を調べられる。Fern は `house enter workroom` で仕事部屋に入ると、`await tools.mcp__house__calendar__list_events({})` を呼べる。別の部屋や外出先で呼ぶと、結果の `isError` が `true` になり、`content` に使える部屋が出る。

サブエージェントも本体と同じ住人として呼ぶ。本体が移動すれば、次に使える道具も変わる。道具の結果は部屋に届かない。移動したまま `reply` すれば移動先に届く。

### オーナーと記憶の拡張

runner は本人のセッションを開くときと、置き場が変わってターンの前に読み直すとき、次の順に置き場を Pi に渡す（[ADR-0039](adr/0039-load-owner-and-memory-extensions-in-the-main-session.md)）。サブエージェントのセッションには、開くときに 1 だけを渡す（[ADR-0110](adr/0110-load-owner-extensions-in-sub-agent-sessions.md)）。

| 順 | 置き場所 | 持ち主 |
| --- | --- | --- |
| 1 | `PENELOPE_OWNER_EXTENSIONS_DIR` が指す絶対パス。任意。sandbox に読み取り専用で mount する | 配置 |
| 2 | `/memory/extensions/`。無ければ読み込まない | エージェント |

- 各置き場は Pi のローカル拡張ソースとして扱う。単独の拡張なら直下の `index.ts` に置く。複数なら、配下の `extensions/` に各 `.ts` ファイルか `index.ts` を持つサブディレクトリを置く。たとえば記憶で複数の拡張を使うときは `/memory/extensions/extensions/greet.ts` に置く。詳しい規則は sandbox の `/opt/penelope/runner/node_modules/@earendil-works/pi-coding-agent/docs/extensions.md` にある。
- HOME や作業ディレクトリからは拡張を自動検出しない。夜の照合係・整理係のセッションには読み込まない。サブエージェントは開いた後の置き場の変更を読み直さず、エラーは名前付きで sandbox のログにだけ出す。runner は対話 UI を起動しない。
- 書き換えは進行中のターンには反映されない。次に本人のターンを始める前に、拡張の置き場の追加・変更・削除を見て、変わっていればセッションの拡張を読み直す。このとき skill も読み直すが、`codemode` は引き続き使える。夜の切り替えや runner の再起動でセッションを開くときも読み込む。
- Pi が報告した読み込みエラーやハンドラの例外は、sandbox のログと次のターンの入力に出す。読み込みエラーの拡張は読み込まず、ハンドラの例外は Pi の扱いに従う（例: `tool_call` の例外はそのツール呼び出しを止める）。
- 記憶の拡張は、初めて試す内容の指紋を HOME の `.penelope-extension-trials.json` に未確認として記録してから読む。その最初のターンが `done` なら確認済みにする。それ以外で終わるか、未確認のまま runner が再起動したら、その内容は次のターンから読み込まない。外した場所と理由はログとターンの入力に出す。未確認の内容に変更すると再び試せるが、すでに外した内容に戻しても読み込まない。オーナーの拡張はこの仕組みでは外さない。

runner は夜の切り替えの制御イベントを受け取ると、本人のセッションの拡張だけに `penelope:sleep` を同期で流す。中身は `{}`。切り替えが済んだ夜の再配送では流さない。送信の念押しや畳む前の問いの最中にも届く。拡張は `pi.events.on("penelope:sleep", handler)` で合図を受け、進行中の仕事を終えた後に次の往復を始めずに済む。

#### 日中の声の道具

オーナーの拡張で、住人として話すモデル（本人）と記憶や作業を担うモデル（裏方）を分ける場合の契約である。日中の本体で声を選んだときだけ適用する。

| 配置の選択 | 本人 | 裏方 |
| --- | --- | --- |
| 既定（[ADR-0155](adr/0155-separate-the-residents-voice-from-background-work.md)） | 発言と睡眠。ほかは配置が選ぶ | 記憶の読み書き、検索、本人への伝言 `tell`。発言の道具は渡さない |
| 両者に通常の道具を渡す（[ADR-0159](adr/0159-share-daytime-tools-between-the-resident-and-the-helper.md)） | 通常の道具すべて | 通常の道具すべてに加え、記憶の一覧、検索、`tell` など |

両者に通常の道具を渡すには、配置が明示的に選び、runner と拡張が以下の契約を満たす必要がある。設定がない場合も、値を判別できない場合も、runner が対応していない場合も、既定の分担に戻す。その場合、裏方の歯止めは従来どおり拡張が掛ける。通常のモデルに戻した後や、夜の振り返りとサブエージェントでは、役割の指示も道具の変更も残さない。

**使える範囲**

- 同じ配置で声を使わない日中の本体が、その時点で使える道具を渡す。Pi のファイル操作・`bash`・`codemode`、runner の送信・睡眠・予約・ジョブ・サブエージェントの操作、配置の拡張の道具も含む。同名の道具は通常の引数と動作にそろえる。モデルから直接呼べるものと `codemode` から呼べるものの区別は変えない。
- 配置が認めたモデルにだけ会話や記憶を渡す。外部への操作は通常と同じ宛先の確認、認可、承認、Sentinel の制約に従う。たとえば新しい A2A の依頼は `job_start` で `ask-agent` を使い、[設定した宛先](#a2a-の宛先)に限る。`reply_to_agent` は受信した Task に返す道具である。声のために連絡先や資格情報を足さない。
- 裏方のモデルが直接呼ぶ道具も、本人と同じ引数検証と実行前後の処理を通す。`reply`・`dm` などの `model-only` をスクリプトやほかの道具から呼ぶ口は加えない。通常の経路が使えなければ実行せず、別の API で送り直さない。

**仕事の受け渡し**

- 返事の前後で道具を替えない。配置のプロンプトで、発言、引き受け、実行の分担、睡眠を決めるのは本人だと伝える。裏方には、引き受け前の作業、代弁、独断の送信や睡眠、済んだ作業のやり直しを禁じる。CLI やジョブを介する場合も同じである。指示に反する送信も通常の権限で実行できる。
- 本人が引き受ける前は、裏方は関連する記憶だけを本人に渡す。引き受けた後は、本人の返事と地の文、道具で何を試みてどうなったかを読み、残った仕事だけを進める。たとえば `job_start` の成功は起動済みであり、完了ではない。結果の出来事を待つ間に同じジョブを起こさない。
- 相手が待つ結果や失敗など、新たに知らせる必要があることだけを `tell` で本人に渡す。`tell` は送信でも返信命令でもない。記憶の保存に成功しただけなら呼び戻さない。裏方の独り言、作業履歴、返事の下書きは本人の履歴に加えない。

**実行の記録**

- 両者の通常の道具は本体の同じ `turn_id` の[途中経過](sandbox-api.md#途中経過)に載せる。裏方から活動の記録に載せるのは通常の道具の呼び出しと結果だけで、独り言や思考は載せない。本人と裏方で `call_id` が衝突しないようにし、`tool_call` と `tool_result` を同じ ID で対応させる。家が `reply`・`dm` を受け取ったら `house_reply` も残す。書式を直した呼び出しは確定したものだけを実行し、元の文から重ねて送らない。
- `answer_via` の念押しは、裏方も含めて該当する送信を試みたかで判定する。失敗した試みでも念押しはしない。試みを成功の証拠にはしない。
- runner は裏方が実行したことと成否を拡張に返す。拡張は `tell` の有無によらず、外部や記憶を変える操作の試みと、済んだ仕事を本体の会話に残す。たとえば送信、記憶への書き込み、完了した検索について、成功・失敗・結果不明を区別する。個々の読み取りの記録は転載しない。

**繰り返しと割り込み**

- 本人には runner の[ツールの繰り返しの歯止め](sandbox-api.md#ツールの繰り返しでターンを終えるとき)をそのまま使う。runner は裏方にもモデルの印によらず同じ拒否・終了条件を適用し、本人とは別に数える。`reply`・`dm`・`reply_to_agent` は送信として数え、`tell` は送信に含めない。
- 同じターンで返事の前後や `tell` の後に裏方を呼び直しても、回数や拒否・終了の判定を引き継ぐ。新しい出来事を本人に渡したときだけ、呼び出しの連続と送信の合計を数え直す。応答数はターンを通して数える。歯止めで裏方を終了したら、そのターンで裏方を再開しない。
- 本人への割り込みが待っていたら、裏方は実行中の道具を終え、次の応答や道具を始めずに本人に戻す。割り込みで戻ることは失敗としない。runner が割り込みを本人に渡す。本人の判断後、裏方は取り消されていない未完の仕事だけを続けられる。実行済みの操作や結果不明の操作は自動でやり直さない。

**失敗と中断、睡眠**

- 裏方が使えないときや時間切れ、裏方の歯止めによる終了時も、本人は会話を続けられる。受け取った伝言は生かし、引き受けた後の失敗や結果不明は本人に一度知らせる。
- 一時停止や停止で本体のターンを中断するときは、runner が裏方も中断する。中断や時間切れは実行中の道具にも伝え、裏方は新しい道具を始めない。成否を確認できない操作は結果不明とし、自動でやり直さない。遅れて届いた結果で本人を呼び戻さない。
- `penelope:sleep` は中断とは異なる。裏方が `sleep` を呼んだ場合も、眠りの合図を受けたら進行中の仕事を終え、新しい往復は始めない。裏方は ack せず、眠りで本人に渡せなかった入力は起床後に再配送を受ける。

#### 日中の追加モデルループ

日中の本体の拡張は、`before_agent_start` や `agent_before_settle` の中で `penelope:day-loop` にコールバックを渡す。runner は同期でそのコールバックに [`RunDayLoop`](../packages/runner/src/day-loop.ts) を渡す。送信の念押しの間も使える。夜、サブエージェント、畳む前の問い、ターンの外では渡さない。拡張の読み直しをまたいで関数を持ち越さず、その都度取得する。拡張は処理が終わるまで `await` する。

次は、配置が同じ道具を両者に渡すと決めた日中の拡張の例である。`model`・`systemPrompt`・`tools`・`timeoutMs` と、何を本人に残すかを決める `summarizeWork` は配置が用意する。関数を取得できなければ、通常の道具を開かずに既定の分担を使う。

```js
let messages = [];
let interruptedCalls = [];
pi.on("before_agent_start", async event => {
  if (event.messageType !== "user") return;
  let run;
  pi.events.emit("penelope:day-loop", accept => { run = accept; });
  if (!run) return useDefaultDivision(event);

  const input = interruptedCalls.length
    ? JSON.stringify({ previousAttempts: interruptedCalls, input: event.prompt })
    : event.prompt;
  const result = await run({
    model, systemPrompt, messages, input, tools,
    signal: AbortSignal.timeout(timeoutMs),
  });
  messages = result.messages;
  if (result.end === "aborted") interruptedCalls.push(...result.calls);
  if (result.end === "done") interruptedCalls = [];
  const content = summarizeWork(result.calls, result.end);
  if (content) return { message: { customType: "work", content, display: false } };
});
```

- `model` は配置が許した実モデルの `{ provider, id }`。runner は本体の Pi に登録され、認証があるモデルを使う。仮想モデルや別の送り先には振り替えない。`thinkingLevel` は省略時 `"off"`。画像の上限、Claude bridge のエラーの伏せ方と枠の報告、提供元の時間切れと再試行の設定は本体と同じ。Pi のセッションによる再試行はしない。
- `systemPrompt` と `input` は文字列。`messages` は Pi の `user`・`assistant`・`toolResult` の履歴で、省略時は空。返る `messages` は今回の入力と応答を含む。中断した場合は渡した履歴を返す。本体の会話には自動で加えない。拡張が履歴の長さと寿命を決める。中断までに済んだ操作は `messages` に残らないので、例では `calls` を次の入力に添える。使用量は中断分も含め、今回の分だけを本体のセッションに会話とは別に記録する。
- `tools` は追加の Pi `ToolDefinition` の配列。省略できる。本体の登録名や追加同士の重複は拒否する。追加分はモデルからだけ呼べる。通常の道具の引数検証と実行は Pi が行い、`tool_call`・`tool_result`・`tool_execution_*` は本体の拡張に渡す。追加分は本体のフックや活動記録に載せない。モデルが並べた呼び出しは順に実行する。
- `codemode` の `store`・`load` は 1 回の `run` の中だけで値を共有する。本体とは別で、`messages` を引き継いでも次の `run` には残らない。MCP は本体の接続を使い、接続中の名前空間をスクリプトが使うと Pi が接続を待つ。配置の道具では、登録時の `pi` は本体、実行時の `ctx.sessionManager` は追加ループを指す。片方に書いた値をもう片方から読めるとは限らない。
- `calls` は今回の直接呼び出しと入れ子の呼び出しを開始順に並べた配列。追加分も含む。各要素は `{ id, name, args, state, output, parentId? }`。通常の道具の `id` は途中経過の `call_id` と同じで、提供元の ID ではない。入れ子の `parentId` は呼び出した道具の `id`。出力は途中経過と同じ長さに切る。
- `state` は道具ごとに `ok`・`error`・`unknown`。検証の失敗や実行の拒否も `error` になる。中断時に結果が届いていない呼び出しと、家や A2A への送信を確認できなかった場合は `unknown`。道具が成功しても、ジョブやスクリプトが頼んだ仕事まで成功したとは限らない。`bash`・`job_start`・`codemode` は名前だけで読み取りと決めず、引数と結果、入れ子の呼び出しを合わせて判断する。
- `end` はループの結果。正常終了（道具の `terminate: true` による終了を含む）は `done`、モデルや準備の失敗は `error`、歯止めは `limit`、割り込みは `steered`。念押し中も、割り込みを受けたら実行中の道具（`codemode` ならスクリプト全体）を終えて次の道具を始めない。進行中の呼び出しに重ねると `busy`、眠りの合図の後に始めると `sleep` を返す。省略可能な `signal` の中断、一時停止、停止、期限切れの関数の使用は `aborted`。どの終了でも `calls` を確認し、結果不明の操作を送り直さない。

### 記憶の拡張を戻す

最初のターンが `done` でも振る舞いがおかしい場合や、ハンドラが戻らずターンが終わらない場合（runner にターン全体の時間上限はない）は、自動では検出しない。本人のセッションが動くなら、オーナーは拡張を外すよう頼める。動かない場合は、runner の外から sandbox のシェルを開く（Kubernetes なら `kubectl exec -it <pod> -c sandbox -- sh`）。

記憶の `.git` は sandbox から読み取り専用で、`git restore --worktree` も index のロックを作るため使えない。動いていたコミットの `extensions/` だけを取り出し、作業ツリーを戻す。以下の `<正常なコミット>` はコミットの参照に置き換える。

```sh
backup=$(mktemp -d)
git -C /memory archive --format=tar --output="$backup/extensions.tar" '<正常なコミット>' -- extensions/ &&
  mv /memory/extensions "$backup/broken-extensions" &&
  tar -xf "$backup/extensions.tar" -C /memory
```

記憶の拡張を全部外すだけなら、`/memory/extensions` を読み込み対象外へ移すだけでよい。ターンを処理できる場合は次のターンで反映される。止まったままなら、拡張を外すか戻してから runner を再起動する。

## アバター

エージェントのアバターは `/memory/avatar/` にある（[ADR-0036](adr/0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md)、[backend.md](backend.md) の「アバター」）。

- backend は、`/memory/avatar/` が無ければ、選んだアバター（`PENELOPE_AVATAR`）を、配置の置き場（`PENELOPE_AVATARS_DIR`）か image の基本のアバターから写す。配置の置き場を先に探す。そのため backend は `/memory` の作業ツリーの一番上にディレクトリを作れる必要がある（共有のグループに書ける）。写したものは `/memory` のグループにし、グループが書けるようにする（ディレクトリには set-group-ID を付ける）。そのため backend は `/memory` のグループに入っている必要がある。
- sandbox の image にアバターは入っていない。エージェントは `/memory/avatar/` だけを読み書きする。
- 自分特有のアバターを使う配置は、アバターのディレクトリ（`<名前>/avatar.json` と表情の画像、`appearance.yaml`・`sdctl-params.yaml`）を置いた volume を backend に読み取りで mount し、`PENELOPE_AVATARS_DIR` で指す。写すのは `/memory/avatar/` が無いときの 1 回だけなので、写したあとは mount を外してよい。記憶にすでにアバターがある配置で置き場を替えても、写し直されない。
- sandbox の `avatar check` は、`/memory/avatar/` を backend と同じ規則で読み、使えないものとその理由を出す（既定の場所は `/memory/avatar`、ほかの場所を引数で渡せる）。
- 配置が `SDCTL_PARAMS` を置いていなければ（空の値も置いたうちに入る）、sandbox の entrypoint が `SDCTL_PARAMS` を `/memory/avatar/sdctl-params.yaml` にする。image の `sdctl` はそのファイルがあるかを呼ぶたびに見て、無ければ params のファイル無しで動く。sandbox が backend より先に起動しても、写されたあとから効く。
- 使い方は image の skill `avatar` にある。
- たんすとポーズの案は記憶に置かず、backend が SQLite と記憶の外の見本で持つ（[wardrobe.md](wardrobe.md#たんすとポーズの案の中身)、[backend.md の「たんすとポーズの案の置き場」](backend.md#たんすとポーズの案の置き場)）。sandbox の `wardrobe` は backend の口を呼ぶ。記憶に `wardrobe.yaml`・`poses.yaml`（最初の写しで入った基本のアバターのものを含む）があれば、backend が 1 回だけ取り込んで記憶から消す（[backend.md の「記憶からたんすを移す」](backend.md#記憶からたんすを移す)）。

## 描き手

立ち絵を描くプロセスである（[ADR-0096](adr/0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)）。何をどう描くかは [wardrobe.md の「描き手」](wardrobe.md#描き手) にある。コードは runner と別の package（`packages/drawer`）にあり、切り抜きの Python もそこ（`packages/drawer/image/`）にある。

- sandbox のコンテナの中で、ユーザー `agent`（UID 1000）として動く。runner が立ち上がるときに子プロセスとして起こし、落ちたら 5 秒から倍にして最大 5 分まで間を空けて起こし直す。runner が止まるときに止める。Pi のセッション、裏の仕事、サブエージェントとは別で、出来事を入れない。
- 動くのは、`HOUSE_URL`・`HOUSE_TOKEN`（家）と `SDCTL_URL`（sd-webui）が設定され、`PENELOPE_DRAWER=on` のときだけである。backend へは runner と同じ `PENELOPE_BACKEND_URL`・`PENELOPE_BACKEND_TOKEN` で、記憶は `PENELOPE_MEMORY`（既定 `/memory`）から読む。自動補充は既定で無効。試験配置で描画先と切り抜きの条件を満たすことを確認してから広げる。
- 外向きの通信は 3 つで、どれも sandbox の UID の通信として Sentinel を通る。backend の sandbox 向けの口（[sandbox-api.md の「描き手」](sandbox-api.md#描き手)）、家のエージェント用 API（[house.md の「立ち絵の在庫」](house/agents.md#立ち絵の在庫)）、`SDCTL_URL` の sd-webui API（描画・拡大）である。描き手は `sdctl` を介さない。鍵はどれもサロゲートで、新しい登録は要らない。
- 描画入力は、たんすとポーズの案を backend の `GET /v1/wardrobe` から、体の線と描画の既定を、その答えの `figure_revision` が指す確定済み `avatar/` の Git ツリーの `appearance.yaml`・`sdctl-params.yaml` から読む。作業ツリーの同名ファイルは読まない。書くのは HOME の下の作業の場所（`~/.cache/penelope/drawer/`）だけで、描きかけの絵を置き、1 枚ごとに消す。`/memory` には書かない。
- 初版の切り抜きは、描き手が sandbox 内の短い子プロセスで `isnet-anime` を ONNX で実行する。実行環境と重みを sandbox image に含め、重みは版と SHA-256 を固定して `/opt/penelope/models/` に置く。モデル用の mount や共有 sd-webui の切り抜き拡張は要らない。
- 試験配置で runner の通常運転と切り抜きが重なるときの sandbox 全体のピークメモリを測る。上限までの余裕が確保できなければ描き手を有効化しない。切り抜きが利用不能なら新規生成を止めるが、家の既存在庫は撮影に使える。
- 描き手のログは sandbox の標準エラーに 1 行ずつ出す。描いた枠、かかった秒、弾いた理由、家と backend の応答の番号だけを書く。タグ、気分の文、画像は書かない。
- 記憶の外の姿の置き場（`/etc/penelope/avatar/` など）を、penelope の image は読まない。配置がそこを `SDCTL_PARAMS` やオーナーの skill で指している間は、その配置の道具がそこを読む。

## 待ち受け

Pod の中のコンテナは網の名前空間を共有するので、TCP の待ち受けには sandbox からも loopback で届く。そのため、Pod の中のコンテナどうしのための口は Unix socket だけで待ち受ける（[ADR-0014](adr/0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md)）。

| コンテナ | Unix socket だけで待ち受ける口 | TCP で待ち受ける口 |
| --- | --- | --- |
| backend | 取り込み口、sandbox 向けの口、コンソールの口（有効にした配置のみ） | Pod の外から呼ばれる口（UI 向けの API、A2A の受け口、ほかの配置から服を足し、たんすの服の一覧を読む `/gifts/outfits`）。設定があるときだけ別のポートで metrics |
| Sentinel | なし（管理口は承認とともに足す。未実装） | 向け直しの受け口（直に届いた通信は断る）。名前解決の受け口は UDP と TCP で待ち受け、直に届いた問い合わせも中継して記録する |
| receivers | Signal の送り口（使う配置だけ） | Pod の外から呼ばれる口（webhook の受け口。[receivers.md](receivers.md) の「HTTP の口」） |
| sandbox | — | sandbox の自由（loopback は止めない） |

- TCP で待ち受ける Pod の外から呼ばれる口は、Pod の外から届くのと同じ確かめ（ログインのセッション、ServiceAccount の token、webhook の署名）を通す。sandbox からも loopback で届くが、扱いは外から届くのと同じである。
- metrics は `PENELOPE_METRICS_LISTEN` で開く。[ADR-0072](adr/0072-number-only-metrics-and-backups-after-sleep.md) に従い、metrics は認証せず、Ingress には載せない。Pod の metrics ポートに届く者は、sandbox の loopback を含め、[数とラベル](backend.md#metrics)を読める。[ADR-0150](adr/0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) の使用量の累計にはモデル ID・使いみち・種類、Claude の使用率とリセット時刻には枠のラベルが付く。

未決:

- 永続の場所を PVC いくつに分けるか、各 volume の mount の場所（`/memory`・`/home/agent`・`/sources` のほか）。

## 網

- init container の [`redirect.sh`](../deploy/kubernetes/base/init/redirect.sh) は、IPv4 と IPv6 の両方で sandbox の UID の通信を向け直す。sandbox のコンテナは `NET_ADMIN` を持たない。
- loopback 以外への TCP は Sentinel の TCP プロキシに向け直す。ただし、宛先が 53 番の TCP と UDP は DNS の受け口に送る。見本では、TCP プロキシは 15001 番、DNS の受け口は 15053 番である。素通し・終端・拒否と記録は [Sentinel の仕様](sentinel-config.md#sentinel-が扱う通信) にある。
- sandbox の UID の loopback への通信は、向け直しも止めもしない。backend の取り込み口、sandbox 向けの口、コンソールの口には、TCP の待ち受けが無いので、loopback からは届かない（上の「待ち受け」）。
- 53 番以外への UDP、TCP と UDP 以外の通信、ほかの UID の通信は向け直さない。向け直されず、Sentinel の受け口にも届かない通信は Sentinel では拒否も記録もしない。必要な制限は配置側の網の規則で行う。

カーネルが `redirect.sh` の規則に対応しないときは、配置が同じ通信を同じ受け口に向け直す規則に差し替えてよい。IPv4 と IPv6 のどちらかでも規則を張れなければ、init container を失敗させ、sandbox を起動しない。

## ServiceAccount の token

- Pod は `automountServiceAccountToken: false`。
- projected の token は必要なコンテナに明示して mount する。Sentinel はそれを鍵の出どころにし、backend は A2A の送り手を TokenReview で確かめるときに使う（[ADR-0010](adr/0010-github-oauth-for-people-tokenreview-for-a2a.md)、[ADR-0018](adr/0018-a2a-tasks-in-the-backend-and-replaceable-sender-checks.md)。gated の assertion だけで確かめる配置では使わない）。
- [家を有効にした配置](../deploy/kubernetes/README.md#家を有効にする)では、gated 用の audience を持つ projected token を receivers と Sentinel に mount する。receivers は家の `sync` に、Sentinel は CLI のサロゲートの差し替えに使う。
- sandbox に projected token は mount しない。kubeconfig や CLI はサロゲートを使う。
- [元のクラスタの外に置く配置](../deploy/kubernetes/README.md#元のクラスタの外に置く)では、projected token の代わりに、配置の取り直し係が元のクラスタから取って書く Secret を、同じコンテナに mount する（[ADR-0136](adr/0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md)）。Secret の更新がファイルに届くよう、`subPath` は使わない。読む側はどちらの形でも同じで、token のファイルを使うたびに読み直す。

## CA

- Sentinel の CA の公開の証明書を、sandbox のシステムの信頼の置き場に入れ、Node と Python がシステムの束を使うよう環境変数を設定する（[ADR-0003](adr/0003-all-egress-through-the-sentinel-passthrough-by-default.md) の Decision「CA は image で信頼させる」）。
- CA の証明書と鍵は Secret に置き、Sentinel のコンテナにだけ mount する。Sentinel は設定の `ca.cert`・`ca.key` でそのファイルを読む（[sentinel-config.md](sentinel-config.md)）。CA は Pod を作り直しても変わらない。
- sandbox は公開の証明書を、image を作るときではなく、起動のときに volume から足す。image は配置ごとの CA を持たず、すべての配置で 1 つにできる（[ADR-0011](adr/0011-a-full-dev-image-and-a-generic-user-home.md)）。
  - 公開の証明書（PEM、拡張子 `.crt`）だけを sandbox の `/etc/penelope/ca/` に読み取りで mount する。CA の鍵の入った Secret をそのまま sandbox に mount しない（証明書だけの ConfigMap か、Secret の `items` で証明書だけを選ぶ）。
  - image の entrypoint が、runner を動かす前に、Debian の束（image が `/usr/share/penelope/ca-certificates.crt` に写しておくもの）とその証明書をつないで、システムの束 `/etc/ssl/certs/ca-certificates.crt` に書く。この束は image でユーザー `agent` が書けるようにしてある。Pi のモデルへの最初の通信より前に入る。
  - `SSL_CERT_FILE`・`NODE_EXTRA_CA_CERTS`・`REQUESTS_CA_BUNDLE` は image でシステムの束を指す。
  - sandbox のルートのファイルシステムは書けるままにする（`readOnlyRootFilesystem` にしない）。
  - `/etc/penelope/ca/` に証明書が無ければ、束は Debian のままである。
