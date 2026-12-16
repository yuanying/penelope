# 0130. 配置が用意した MCP サーバーの道具を Pi の codemode 経由で渡す

- Date: 2026-12-16
- Status: Accepted（未実装）

## Context

MCP は、サーバーが提供する道具を調べて呼び出すためのプロトコルである。runner は Pi の SDK でセッションを開き、JavaScript で道具を呼べる `codemode` を本体とサブエージェントに渡している。外部の MCP サーバーには接続していない。ADR-0062 の「本 ADR で決定しないこと」で残した、MCP の接続・認証・道具の公開方法と `tool_search` の採否を決める。

Pi の MCP 拡張は、既定ではユーザーと信頼済みのプロジェクトの設定を読み、ほかの拡張が登録したサーバーにも接続する。住人は HOME や作業ディレクトリに書き込める。さらに、Pi 自身で OAuth にサインインすると、本物のトークンが sandbox に残る。配置が接続先を決め、本物の鍵を Sentinel にだけ渡すには、拡張を既定のまま使えない。

## Decision

### 1. 配置が選んだサーバーにだけ接続する

配置は、HTTP で接続する MCP サーバーの設定を sandbox に読み取り専用で置く。runner は Pi の MCP 拡張にその設定だけを渡す。HOME、作業ディレクトリ、ほかの拡張からはサーバーを追加しない。配置が設定しなければ MCP は使わない。

対象は `codemode` のある本体（夜の振り返りを含む）とサブエージェントである。夜の照合係・整理係と記憶評価には接続も道具も加えない。

### 2. モデルに道具を一つずつ宣言しない

Pi は MCP の道具を `codemode` からだけ呼べるようにする。システムプロンプトの `codemode` 節には、使えるサーバーごとに名前と配置が書いた説明を 1 行で出す。住人は `api()` で道具を調べ、呼び出した結果をスクリプト内で絞ってモデルに返せる。配置は道具ごとに `hidden` を指定し、`codemode` からも隠せる。`tool_search` は読み込まない。既存の道具の呼び方と畳み込みは変えない。

### 3. 本物の鍵を sandbox に渡さない

配置は接続先を Sentinel に登録し、使い方と注意を文書に書く。この登録と文書の組がコネクタである。sandbox には本物の鍵の代わりにサロゲートを環境変数で渡す。Pi は HTTPS で Bearer サロゲートを送り、Sentinel が登録したホストへの要求でだけ本物の鍵に差し替える。鍵が読めなければ上流へ送らない。

トークンの更新が必要なら、配置が penelope の外で鍵の出どころを更新する。Pi の OAuth も、モデルの提供元の資格情報を使う `auth.provider` も使わない。認証に失敗しても別の認証に切り替えない。

### 4. 使えないサーバーがあってもセッションを続ける

設定ファイルを読めなければ MCP なしで続ける。サロゲートがない場合やサーバーの設定に誤りがある場合は、そのサーバーだけを外す。道具を直接宣言する `direct` と、検索後に宣言する `deferred` は、道具ごとの指定でも誤りとする。接続は裏で行い、一つの接続や認証の失敗でほかのサーバーやセッションを止めない。runner は設定と接続の失敗をログに書く。鍵とサロゲートの値は書かない。

### 本 ADR で決定しないこと

- 設定の置き場所と書式（委譲先: Pod の形の仕様「配置の MCP サーバー」）。接続先、使う鍵、更新の方法は各配置の管理者が決める。
- ローカルのプロセスを起こして標準入出力でつなぐ方式（stdio）の採否は、必要になったときに runner の担当が別の ADR で決める。
- 個々の MCP 操作を通信の段階で止める判定は、Sentinel のコネクタのプラグインの設計に委ねる。

## Consequences

- サーバーに道具が増えても、モデルへの要求に道具の定義は増えない。畳み込みが短くするのは終了したターンの履歴であり、毎回送る定義は減らせない。代わりに、初めて使う道具はスクリプトから調べる手間がかかる。接続中ならその場で待つ。
- `hidden` は `codemode` からの呼び出しを止めるだけである。住人が `curl` で同じ MCP サーバーを直接呼べば、Sentinel は同じサロゲートを差し替える。操作そのものを禁止するには Sentinel 側で止める必要がある。
- Sentinel は差し替えのたびに鍵のファイルを読み直すので、更新のために runner を再起動する必要はない。一方で、配置が更新を止めると期限切れの鍵では呼び出せなくなる。

## Related ADRs

- Related: [ADR-0062 本体とサブエージェントに Pi の codemode を加える](0062-add-codemode-to-main-and-sub-agent-sessions.md)
- Related: [ADR-0003 sandbox の外向きはすべて Sentinel を通し、既定は素通しで記録する](0003-all-egress-through-the-sentinel-passthrough-by-default.md)
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)
- Related: [ADR-0020 コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す](0020-connectors-with-a-usage-document-listed-in-the-prompt.md)

## References

- `@earendil-works/pi-coding-agent` 1.10.0 の `docs/sdk.md`「Codemode and MCP」、`examples/sdk/14-codemode-mcp.ts`、`docs/mcp.md`「Configure servers」「Authenticate with OAuth」「Control tool exposure」「Use resources」（2026-12-16 確認）。接続、認証、道具の公開範囲。
- 同パッケージの `dist/extensions/mcp/index.d.ts` の `McpExtensionOptions`、`index.js` の `createMcpExtension`・`registeredServers`、`runtime.js` の `usesOAuth`・`createDefaultTransport`（2026-12-16 確認）。設定の差し替え、拡張による登録、認証の選び方。
- [変更前の `pi.ts` の `openSession`](https://github.com/yuanying/penelope/blob/502a940a7ffe2283414ca308bc5082b829ad7f48/packages/runner/src/pi.ts)、[`fold.ts` の `foldTurn`](../../packages/runner/src/fold.ts)、[`credentials.go` の `Swap` と `Files.Key`](../../internal/credentials/credentials.go)（2026-12-16 確認）。セッションに渡す道具、畳み込み、鍵の差し替え。
- [Pod の形の仕様「配置の MCP サーバー」](../pod.md#配置の-mcp-サーバー)、[Sentinel の設定と記録の仕様「コネクタのプラグイン」](../sentinel-config.md#コネクタのプラグイン)・[「コネクタの文書」](../sentinel-config.md#コネクタの文書)（2026-12-16 確認）。
