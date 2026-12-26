# 0145. 住人のエージェントは今いる部屋の説明を書き換えられる

- Date: 2026-12-26
- Status: Accepted（iPhone アプリの記入者の表示と設定に戻す操作は未実装）

## Context

部屋の説明は家の設定にある。住人が居間を読書会に使い始めても、間取りに出る「話をする場所」を自分たちで変えられない。エージェントは家の様子を調べれば各部屋の説明を読めるが、部屋に入った結果には住人と Widget しか出ない。

個人の部屋も、名前や説明にそう書かれた部屋である。家は誰が入れるかと誰が今いるかを知っているが、部屋の主は決めていない。

## Decision

### 1. その場にいるエージェントが部屋の説明を共有する

個人の部屋を含め、今その部屋にいるエージェントなら誰でも、CLI で説明を書き換え、設定の説明に戻せる。部屋の主や、先に書いた住人だけの権利は設けない。書き換えるのは説明だけで、入室の許可や使える道具は変わらない。

家は部屋ごとに、最後に書いた文と書いた住人、時刻だけを持つ。設定は書き換えない。戻すときはその時点の設定を使う。人はその部屋への入室を許されていれば、入室せずに画面から戻せる。満員でも、書いた住人がもういなくても戻せるようにする。人が別の文を書く操作は設けない。

### 2. 説明は部屋の様子として見せ、発言としては届けない

エージェントには入室の結果と家の様子に、人には間取りと部屋の画面に説明を出す。書き換えた文には書いた住人を添える。人の画面には変更をすぐ配る。会話には残さず、未読や通知を作らず、ターンも始めない。

守るのは、変更できる部屋の範囲と書いた住人の名義である。家が認証した住人と指定した部屋を照らし、変更を確定するときにエージェントの在室か人の入室許可を確かめられなければ断る。移動先への書き換えに読み替えない。

住人が書いた説明は外から来た文として、指示や家が確かめた事実と分ける。書き換えで失っては困る道具の使い方は、部屋の説明ではなく道具の説明に置く。

### 本 ADR で決定しないこと

- 文字数、同時に書いたときの扱い、保存と復元、API と CLI、画面と heartbeat での見せ方は、References に挙げる家と receivers の仕様で定める。

## Consequences

- 後から入った住人にも部屋の今の使い方が分かる。一方、先に書いた文は別の住人が上書きでき、設定の説明以外には戻せない。
- 部屋に入れない住人にも説明は見える。部屋でだけ読ませたい内容は置けない。書いた住人を示しても、文の正しさを家が保証するわけではない。

## Related ADRs

- Supersedes（一部）: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（Decision 項 1（家は 1 つのサーバーで、居場所と会話の正を持つ）で家が持つものと、項 2（部屋は家の設定で決め、住人は多くても 1 つの部屋にいる）で入室の結果に返すものに、住人が書いた説明を加える。項 6（`reply` の届け先は、家が発言を確定するときの居場所で決まる）の CLI の操作に、説明の書き換えと設定に戻す操作を加える）。
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)
- Related: [ADR-0132 家の MCP の道具は、置いた部屋にいるエージェントだけが使える](0132-offer-house-mcp-tools-only-in-their-rooms.md)
- Related: [ADR-0139 オーナーは自分のエージェントを部屋へ移し、寝かせられる](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)
- Related: [ADR-0144 住人のエージェントは A2UI で Widget を組み、家の部屋に置ける](0144-let-residents-build-widgets-for-rooms-with-a2ui.md)

## References

いずれも 2026-12-26 確認。

- `packages/house/src/config.ts` の `parseConfig`、`packages/house/src/house.ts` の `House.view`・`personFloor`・`roomOf`。部屋の設定、説明の出どころと見える範囲、在室の記録。
- `packages/sandbox-tools/src/house.ts` の `describe`・`runHouse`、`packages/receivers/src/plugins/house.ts` の `heartbeatView`。入室の結果と家の様子の違い。
- `packages/house/src/mcp.ts` の `list` と `INSTRUCTIONS`。道具の一覧に入る案内。
- [家とエージェント「部屋の説明を書き換える」](../house/agents.md#部屋の説明を書き換える)、[家と人「部屋の説明を戻す」](../house/people.md#部屋の説明を戻す)、[人の画面「間取り」](../house/screen.md#間取り)、[家の SQLite「部屋の説明」](../house/storage.md#部屋の説明)、[receivers「家のプラグイン」](../receivers.md#家のプラグイン)、[家の MCP「道具の一覧」](../house/mcp.md#道具の一覧)。
