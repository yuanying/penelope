# 家の MCP

家は、[部屋に置いた上流](config.md#部屋に置く-mcp-サーバー)の道具を一つの MCP サーバーにまとめます。エージェントが一覧を見るのに入室は要りません。家が在室を確かめるのは、道具を呼ぶたびです。配置での登録は [Pod の形の仕様](../pod.md#家の-mcp-を使う)にあります。

## エージェントから家への要求

`POST /v1/agent/mcp` は MCP 2025-11-25 の [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) です。`mcp` の設定がなければ `404` を返します。

- [エージェントの認証](config.md#エージェントの認証)を要求ごとに行います。未認証や未登録なら `401`、認証サービスが使えなければ `503` です。人の cookie や端末の資格では呼べません。ブラウザからは使わないため、`Origin` があれば `403` を返します。
- 本文は `application/json` の JSON-RPC 2.0 メッセージ 1 件です。[エージェント用 API](agents.md#エージェント用-api) の通常の本文上限、`413` と `415` を使います。要求には `200` で同じ `id` の JSON-RPC 応答を、受け付けた通知には本文なしの `202` を返します。セッション ID は発行しません。`GET` と `DELETE` は `405` です。SSE は使いません。
- [初期化](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)では `initialize` に `protocolVersion: "2025-11-25"`、`serverInfo`、`capabilities: {"tools":{}}`、後述の `instructions` を返します。`notifications/initialized` を受け、`ping` には空のオブジェクトを返します。対応しない `MCP-Protocol-Version` は `400` です。
- 上流に取り次ぐ操作は [Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) の `tools/list` と `tools/call` だけです。リソース、プロンプト、上流の任意のメソッドを呼ぶ口は設けません。未知の要求は `-32601`、不正な引数形式は `-32602` です。

### 道具の一覧

`tools/list` には、どこかの部屋に置いた上流から中継を通して取得した定義のうち、設定で許した名前だけを返します。同じ上流が複数の部屋にあっても道具は 1 件です。呼び手の入室許可、在室、定員では絞りません。部屋を移っても一覧の変更は通知しません。

家が返すのは、家が付けた `name`、上流の `inputSchema`、家が組み立てた `description` です。`description` には使える部屋の ID、次の共通の案内、[設定の `hint`](config.md#部屋に置く-mcp-サーバー)、上流の説明をこの順に入れます。`hint` と上流の説明はあるときだけ入れます。`initialize` の `instructions` には共通の案内だけを入れます。上流からの `instructions` は使いません。

> Results can be large. Filter them in codemode, or ask a sub-agent to read them and return only a summary.

書斎で検索結果から原本を取る方法など、道具ごとの手順は共通の案内にはありません。上流の説明だけでは分からない場合は、配置で検索の道具の `hint` に原本を取る道具の名前と渡す値を書きます。部屋の説明は設定の文も住人の文も一覧に使いません。`hint` を書いても道具を呼べる範囲は変わりません。

たとえば、検索と原本の取得を許す上流の設定は次の形です。

```json
{
	"id": "books",
	"tools": [
		{ "name": "search", "hint": "Use books__read with the result ID to read the original." },
		{ "name": "read" }
	]
}
```

一覧は `{"tools":[...]}` の 1 ページです。上流が返さない道具を補いません。中継から一覧を取れない上流や、定義が重複している上流はその応答から外します。どの上流からも取得できなければ `-32603` を返します。置いた道具が初めからなければ空の一覧です。

### 道具の呼び出し

`tools/call` の例です。

```json
{
	"jsonrpc": "2.0", "id": 7, "method": "tools/call",
	"params": { "name": "calendar__list_events", "arguments": {} }
}
```

1. 家が出す名前を、部屋に置いた上流と許した道具の組に完全一致で照らします。一覧を取得したことは許可になりません。未登録なら `-32602`（`Unknown tool`）を返します。`arguments` はオブジェクトで、省略時は `{}` です。
2. 家は中継へ送る直前に、認証したエージェントの居場所を家の在室記録から引きます。その部屋への入室が許され、部屋にその上流がある場合だけ送ります。接続時の居場所や、要求に書かれた身元・部屋は使いません。定員に達していても在室者は使えます。
3. その上流を置いた部屋にいなければ中継を呼ばず、`isError: true` の道具の結果に、その上流を置いた全部屋の ID を設定順で示します。入室を許された部屋が一つもない場合はその旨も伝えます。入室は代行しません。

```json
{
	"jsonrpc": "2.0", "id": 7,
	"result": {
		"isError": true,
		"content": [{ "type": "text", "text": "Available in: workroom. You are not in one of these rooms." }]
	}
}
```

在室の確認自体に失敗した場合は、呼び出しを送らず `-32603` を返します。送った後に移動しても取り消しません。結果は呼び出し元にだけ返し、部屋の記録には入れません。本人の承認が要るときだけ、まず[承認待ちを返し、結果を出来事で届けます](approvals.md#住人への結果の配送)。元の呼び出しの続きなので、移動後も在室を確かめ直しません。次の呼び出しでは改めて在室を確かめます。

## 家から中継への要求

家は `relay.url` に次のパスを付け、HTTPS で JSON を送ります。中継は上流の ID から接続先と資格を引き、上流との MCP の接続を扱います。家と中継の間では JSON-RPC の封筒を使いません。

| 操作 | 本文 | `200` の JSON 本文 |
| --- | --- | --- |
| `POST /v1/servers/<id>/tools/list` | `{}` | `{"tools":[...]}`。中継が上流の全ページをまとめた定義。居場所を伴わない一覧の取得に限る |
| `POST /v1/servers/<id>/tools/call` | 下の例 | MCP の `CallToolResult`。`content` と、あれば `structuredContent`、`isError` |

```json
{
	"resident_id": "fern", "room_id": "workroom",
	"name": "list_events", "arguments": {}
}
```

`tools/call` だけは、`200` の代わりに `202` で[承認待ち](approvals.md#中継が返す承認待ち)が返ることがあります。家は元の呼び出しを送り直さず、[回答、結果の取得、受領](approvals.md#家と中継の回答と結果)を別の要求で行います。

- 家は要求ごとに `relay.token_file` を読み、`Authorization: Bearer` で渡します。中継は Kubernetes の TokenReview で、中継専用の audience と、許した家の ServiceAccount の完全一致を確かめます。token が不正なら `401`、別の主体なら `403`、確かめられなければ `503` とし、上流を呼びません。配置の ServiceAccount は許しません。
- 家は `resident_id` と `room_id` を確かめた値で組み立て、`name` を上流の元の名前に戻します。呼び手から写すのは `arguments` の中だけです。HTTP ヘッダーや `_meta` は転送しません。中継は `tools/call` で必須の 4 欄のどれかが欠けていれば `400`、未登録の上流なら `404` を返します。住人と部屋の ID は中継までとし、上流の道具の引数には足しません。
- 中継は上流の道具が返す失敗も `200` の `isError: true` で返します。上流との通信や認証の失敗は `502` です。家はリダイレクトを追いません。
- 中継は、認証と上流の全ページの取得を含む 1 件の要求を 25 秒で打ち切り、`504` を返します。家は中継の応答を本文まで 30 秒待ちます。
- 中継への要求本文は 64 KiB までです。超えた場合、中継は `413` を返します。中継が返す JSON は全ページを合わせて 8 MiB までで、超えた場合は `502` を返します。家も展開後の応答本文が 8 MiB を超えたら失敗とします。成功時の `200` と `202` 以外の応答本文は使いません。
- `tools/call` で家が token を読めない、正しい結果も承認待ちも得られない、または通信が途切れた場合は、呼び出し元に `isError: true` と短い失敗理由を返します。送信後に結果が分からなければ、書き込みが済んだ可能性も伝えます。家も中継も道具の呼び出しを自動で再送しません。
- 中継や上流の HTTP エラー本文、認証ヘッダー、鍵はエージェントに返しません。家と中継のログには資格、引数、結果の本文を残しません。
