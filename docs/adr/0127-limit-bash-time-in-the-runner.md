# 0127. 配置が決めた秒数を Pi の `bash` の既定値と上限にする

- Date: 2026-12-13
- Status: Accepted

## Context

Pi の組み込みの `bash` はコマンドが終わるまで結果を返さない。モデルが `timeout` を省くと時間制限はない。裏の仕事との使い分けを苦手とするモデルが、ファイルへの追記を待ち続ける `tail -f` をそのまま `bash` で動かすと、ターンがそこで止まる。

本体には、コマンドを裏で起こしてすぐに戻り、終了を出来事で受け取る `job_start` がある。日中の一部のモデルには使い分けも伝えているが、説明だけでは `bash` の待ち時間は限れない。

## Decision

### 1. runner が実行前に待ち時間を限る

配置は runner の環境変数で、組み込みの `bash` に使う秒数を指定できる。指定がなければ引数もモデルへの説明も結果も変えない。

指定があれば、runner は Pi の拡張を使って `timeout` の省略を補い、長い指定をその秒数に縮める。短い指定は残す。既定値だけではモデルが長く指定したときに効かず、明示した値の上限だけでは省略したときに効かない。どちらも同じターンを待たせるので、一つの値で両方を決める。コマンドを止めるのは Pi に任せる。

対象は全セッションでモデルが呼ぶ `bash` で、codemode の中からの呼び出しも含む。夜の振り返りは本体のセッションで行う。照合係と整理係に `bash` は加えない。`job_start` は引き続き裏の仕事の上限に従う。

### 2. 実行前と時間切れの両方で知らせる

時間制限はモデルによらない実行環境の事実なので、モデルごとの補強ではなく runner のシステムプロンプトに書く。本体では裏の仕事の説明の冒頭に、サブエージェントでは作業環境の説明に置く。`bash` はすぐ終わるコマンド用で、設定した秒数で強制終了すること、長い処理や `tail -f` のように終わらない処理には `job_start` があることを伝える。

時間切れの結果には、Pi が示す実際の秒数を残し、長い処理には `job_start` を使えることを添える。サブエージェントは `job_start` を持たないので、どちらの説明でも本体に頼むよう伝える。

### 本 ADR で決定しないこと

- 環境変数の名前と値の範囲（委譲先: sandbox 向けの口の仕様書「裏の仕事（runner）」）
- 制限を設けるかどうかと秒数（委譲先: 各配置の管理者）

## Consequences

- 終わらないコマンドを選んでも、時間切れの結果を受け取ってターンを続けられる。一方、正常に進んでいても上限に達したコマンドは途中で止まる。
- 時間切れまでの変更は残る。同じ処理を二重に走らせないよう、runner は裏の仕事として自動でやり直さない。
- 組み込みの `bash` のツール定義には、`timeout` に既定値はないという Pi の説明が残る。runner が設ける時間制限は、システムプロンプトの知らせと時間切れの結果に添える案内で補う。
- Pi が時間切れをエラーの文で伝えるため、その文が変わると案内を添えられなくなる。時間制限そのものは文の判定に依存しない。

## Alternatives Considered

- **Pi の設定を待つ。** 組み込みの `bash` に既定値と上限を指定する設定はない。拡張で引数を変えられるため、待つ必要はない。
- **`bash` を自前のツールに置き換える。** 出力の切り詰めやプロセスの停止まで runner が保守することになる。待ち時間を指定するだけなら組み込みのままで足りる。

## Related ADRs

- Related: [ADR-0001 1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md)
- Related: [ADR-0030 裏の仕事は runner が道具で起こし、終わったら出力の末尾を持つ出来事を本体に入れる](0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)
- Related: [ADR-0062 本体とサブエージェントに Pi の codemode を加える](0062-add-codemode-to-main-and-sub-agent-sessions.md)
- Related: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)

## References

- `@earendil-works/pi-coding-agent` 1.8.0 の `dist/core/tools/bash.js` の `bashSchema`・`resolveTimeoutMs`・`createLocalShellOperations`・`createShellToolDefinition`、`docs/settings.md` の「Shell」、`docs/environment-variables.md` の「Pi Process Configuration」（2026-12-13 確認）。待ち時間、停止、時間切れの結果、設定の範囲。
- 同パッケージの `docs/extensions.md` の「tool_call」「tool_result」「Calling Other Tools」と `dist/extensions/codemode/execute.js` の `toScriptValue`（2026-12-13 確認）。実行前の引数の変更、結果への追記、入れ子の呼び出し。
- [`runner.ts`](../../packages/runner/src/runner.ts) の `Runner`、[`pi.ts`](../../packages/runner/src/pi.ts) の `openSession`、[`night.ts`](../../packages/runner/src/night.ts) の `Night.run` と `Night.worker`、[`prompts.ts`](../../packages/runner/src/prompts.ts) の `daytimeGuidance`（2026-12-13 確認）。セッションごとの道具と説明。
- [sandbox 向けの口の仕様書「裏の仕事（runner）」](../sandbox-api.md#裏の仕事runner) と [`jobs.ts`](../../packages/runner/src/jobs.ts) の `Jobs.start`（2026-12-13 確認）。設定の範囲と裏の仕事の上限。
