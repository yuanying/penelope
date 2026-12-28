# 0149. サブエージェントのモデルはオーナーが既定を選び、本体が仕事ごとに替えられる

- Date: 2026-12-28
- Status: Accepted（未実装）

## Context

サブエージェントは本体と別のセッションを持ち、失敗しても同じ文脈で続きを受け取れる。
runner はどちらにもターンの前に日中の設定を適用する。設定画面では夜の照合係と整理係にだけ別の組を保存できる。
本体が頼みや続きを送る道具にもモデルの指定がない。利用枠を使い切った仕事だけを別のモデルで続けたくても、日中の設定を替えると本体やほかの仕事まで替わる。

## Decision

対象は本体が起こすサブエージェントだけである。本体の日中と夜の振り返り、夜の照合係と整理係の選び方は変えない。

### 1. オーナーが既定を選び、本体が仕事ごとに指定する

- オーナーは設定画面で、配置ごとにサブエージェント用のモデルと思考の深さを 1 組保存できる。保存を取り消せば「日中と同じ」に戻る。配置に別の既定は設けない。保存と取り消しにはオーナーのログインを要する。
- 本体は、起こすときと、止まっている相手に続きを送るときに、モデルと思考の深さを別々に指定できる。本体だけの道具で候補と既定を調べ、一覧で各サブエージェントが使うモデルを見られる。オーナーの設定は書き換えられない。
- 本体が選べるのは runner がオーナーに示す候補すべてである。既定は利用を許す範囲ではない。Claude bridge も使えるときだけ候補に含める。道具に鍵や接続先は渡さない。
- 役割のファイルは引き続きプロンプトの本文だけを決める。モデルも思考の深さも front matter には持たせない。同じ役割でも、仕事や残っている利用枠に応じて選べるようにする。

### 2. 指定した欄だけを残し、指定のない欄は毎ターン決める

- モデルと思考の深さはそれぞれ、本体の指定、オーナーが保存したサブエージェント用の組、日中の組の順に決める。走っているターンは変えない。
- 本体の指定は続きや runner の再起動をまたいで残す。続きでは片方だけ替えたり、指定を外して既定に戻したりできる。指定のない欄を前のターンの値で固定しない。
- 同じセッションで切り替える。対応しない思考の深さの調整は、既定から引いた場合も本体が指定した場合も Pi に任せる。小さいコンテキストへ替える前の圧縮は日中と同じ扱いにする。

### 3. 本体が選んだモデルを黙って替えない

- 本体が候補にないモデルを指定したら、頼みを受けずに候補を返す。受けた後に指定したモデルが使えなくなったら、その実行を失敗として本体に知らせ、続きの指示を待つ。
- オーナーが保存したサブエージェントのモデルが候補から消えたら、夜の係と同じくログに残して日中の組を使う。ただし、使うはずの Claude bridge が利用できなければ、代わりを選ばず失敗させる。利用枠や要求の失敗を理由に runner が自動で別のモデルを探すことはない。

### 本 ADR で決定しないこと

- 設定の読み書きと表示（委譲先: UI 向けの API の仕様「設定」、backend の仕様「状態」）
- 道具の引数、単価、記録と設定の受け渡し（委譲先: sandbox 向けの口の仕様「サブエージェントを扱うツール（runner）」「モデルの設定」）

## Consequences

- 本体は枠切れの仕事だけを、文脈を捨てずに別のモデルで続けられる。切り替え前の圧縮にも元のモデルの枠が要り、切り替え先に履歴が収まる保証はない。
- 本体が別の provider を選ぶと、その仕事の履歴もその provider に送られる。配置ではどの候補にも仕事を任せられることが前提になる。
- オーナーが既定を替えても、本体が指定した欄は替わらない。オーナーの拡張が振り分ける仮想モデルでは、選んだ名前と、使用量に載る実際に答えたモデルが異なる。

## Related ADRs

- Supersedes（一部）: [ADR-0022 サブエージェントは runner が非同期に回し、本体とだけツールと自分宛ての出来事でやりとりする](0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md) の Decision 項 5（サブエージェントを扱うのは、本体だけに渡すツール）の道具と引数を拡張する。「本 ADR で決定しないこと」のうち、役割のファイルでモデルと思考の深さを選ぶ案は採らない。
- Supersedes（一部）: [ADR-0043 モデルと思考の深さはオーナーが設定画面で選ぶ](0043-the-owner-picks-the-model-and-thinking-level-in-the-web-ui.md) の Decision 項 3（各ターンでの設定の適用）のうち、サブエージェントも一律に日中の設定に従う点。
- Supersedes（一部）: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md) の Decision 項 2（同じ設定画面で選ぶ）のうち、サブエージェントに日中の選択を適用する点。項 5（失敗はオーナーに見せ、自動でモデルを替えない）は維持する。
- Related: [ADR-0044 夜は記憶を原本と照合してから整理し、週に一度は棚卸しする](0044-check-memory-against-records-before-nightly-organization.md) の Decision 項 5（夜の係にだけ別のモデルを手で選べるようにする）。夜の組とは独立させる。
- Related: [ADR-0110 サブエージェントのセッションにもオーナーの拡張を読み込む](0110-load-owner-extensions-in-sub-agent-sessions.md)
- Related: [ADR-0148 個人のページにモデルの使用量とドル換算の目安を日ごとに出す](0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md)

## References

いずれも 2026-12-28 確認。

- [runner の `TurnModels`](../../packages/runner/src/model-settings.ts) の `report`・`prepare`・`prepareNight`・`switchTo`、[backend の `ModelSettings`](../../packages/backend/src/model-settings.ts) の `read`・`saveNight`（候補、日中と夜の設定、圧縮）
- [runner の `subAgentTools`](../../packages/runner/src/tools.ts)、[`SubAgents`](../../packages/runner/src/subagents.ts) の `role`・`send`・`run` と `keepingRegisteredVirtualModels`（引数、セッションの継続、失敗の知らせ、仮想モデルの登録）
- `@earendil-works/pi-coding-agent` の `dist/core/agent-session.js` の `setThinkingLevel`、`dist/core/model-runtime.js` の `resolveModel`、`dist/core/virtual-models.js` の `createVirtualModel`・`getBranchSelection`、`@earendil-works/pi-ai` の `dist/models.js` の `calculateCost`、[runner の `usageSample`](../../packages/runner/src/usage-sample.ts)（深さの調整、振り分け先と使用量）
- [UI 向けの API の仕様「設定」](../ui-api.md#設定)、[backend の仕様「状態」](../backend.md#状態)、[sandbox 向けの口の仕様「サブエージェントを扱うツール（runner）」](../sandbox-api.md#サブエージェントを扱うツールrunner)・[「モデルの設定」](../sandbox-api.md#モデルの設定)
