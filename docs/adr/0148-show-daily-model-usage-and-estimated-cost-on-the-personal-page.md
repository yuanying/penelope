# 0148. 個人のページにモデルの使用量とドル換算の目安を日ごとに出す

- Date: 2026-12-28
- Status: Accepted（一部を [ADR-0150](0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) で置き換え）

## Context

オーナーは、住人がいつ、何に、どれだけトークンを使ったか、API の単価で何ドルに相当するかを知りたい。
活動の記録にはターンの結果があるが、使用量は無い。眠気のために知らせるのは、日中の本体が最後に使った文脈の大きさである。
ツールを使って何度もモデルを呼ぶターンの合計でも、夜の整理やサブエージェントを含む量でもない。

Pi はモデルの返事に入力・出力・キャッシュ読み・キャッシュ書きのトークン数と換算額を持つ。
ただし、定額の契約でも API の単価が付くことがあり、逆に Claude bridge は単価をすべて 0 で登録する。
また、提供元が返した額で合計だけを置き換える場合がある。請求額と単価から求めた内訳は同じものではない。

## Decision

対象は 1 配置の runner が住人のために行うモデル呼び出しと、オーナーが見る個人のページである。
ADR-0038 の Context にある「トークン数と料金は出さない」をこの範囲で置き換える。活動の記録には足さない。

### 1. 使用量は Pi のセッションの記録だけから拾う

- runner はファイルごとに前回の続きから読む。初めて読むファイルは先頭から取り込む。失敗・中断や再試行前の返事も記録に残った分を数える。記憶の評価用の呼び出しは含めない。
- 返事が記録された日を配置の時間帯で区切り、モデルと使いみちに分ける。使いみちは日中のターン、サブエージェント、夜の整理、畳み込みの 4 つ。Pi の文脈の要約はどのセッションでも畳み込みに数える。
- 夜の整理には照合係・整理係と、本体のセッションに印が残る振り返りを含める。印の無い過去の振り返りは日中のターンに数える。
- runner は再起動しても同じ報告を同じ ID で送り直す。backend は受領から 30 日間は同じ報告を二度足さない。ほかの報告が届いていることを受領の条件にしない。

### 2. 額は API の単価で換算し、記録した後は変えない

- 使ったときの種類別の額を小数のまま足し、表示するときだけ丸める。提供元の請求額は使わない。4 種ともちょうど 0 なら、無料と判別できないので「単価なし」とする。
- 定額の枠で動く Claude bridge だけは、記録を読むときの Pi 同梱の Anthropic の API 単価で換算する。同じ ID が無いか単価がすべて 0 なら「単価なし」とする。
- 単価なしの分もトークンに数え、額からは除き、除いた量を示す。個人のページの「使用量」で額とトークンを同じ日付で上下に並べ、期間の合計を残したまま選んだ日の内訳も見せる。

### 3. 日計はオーナーだけに見せ、記録の失敗で会話を止めない

- backend の SQLite に、日・モデル・使いみちごとの合計だけを 1 年残す。個々の返事は残さない。読めるのは配置のオーナーのログインを確かめた UI の口だけとし、sandbox に集計結果を返さない。
- 使用量の報告には通常の sandbox の認証を要する。認証できなければ読み書きとも断る。会話の中身や鍵を使用量の報告やログに出さない。読めない記録の中身も例外にしない。
- 会話は過去の取り込みや送信の完了を待たずに続ける。使用量を残せなくても、ターンの終わり、記憶のコミット、出来事の受け取りは断らない。

### 本 ADR で決定しないこと

- 記録の読み方、送信の単位と再送（委譲先: sandbox 向けの口の仕様「使用量」）
- 表と移行、期限の扱い（委譲先: backend の仕様「使用量」）
- 期間の選択肢、内訳と少額の表示（委譲先: UI 向けの API の仕様「使用量」）

## Consequences

- キャッシュ読みが増えてトークンが増えた日と、額も増えた日を見分けられる。単価の訂正で以前見た日計は動かない。
- 長い文脈の割増は 1 回の入力ごとに決まる。例えば入力が 272,000 トークンを超えると割増になるモデルでは、日計だけから割増を計算し直せない。過去の単価の誤りも直せないことを受け入れる。
- 初回の取り込み中は過去の分が途中まで見える。要約が失敗してやり直した分は記録に残らないので数えない。日をまたいだ要約は記録した日にまとまる。
- Claude bridge の分は Pi に返った量だけである。Claude Code 内部のやり直しや裏の呼び出しは含まれず、少なめに出ることがある。差の大きさは測っていない。
- バックアップは DB と HOME を別々に写す。復元で時点がずれても後続の報告は止まらない。読み取り位置と日計のずれによる欠落や重複、受領の記録を消した後の再送による重複は、目安の数字として受け入れる。

## Alternatives Considered

- 新しい分だけモデル呼び出しを試行ごとに横取りすると、過去の記録を読む処理と合わせて拾い方が 2 本になる。どこまでが過去かを決め、試行ごとの送信待ちも別に残す必要がある。
- ターンの終わりに使用量を付けると、途中で runner が落ちたターンやモデルの切り替えに伴う要約を拾いにくい。
- 連続番号の最後だけを残すと、古い DB を復元したときに欠番を待ち続ける。逆に HOME が古いと、新しい報告が受領済みとみなされ、記録されないまま成功が返る。

## Related ADRs

- Related: [ADR-0154 夜に日記を要約し、最近の出来事と習慣を本体のセッションに引き継ぐ](0154-carry-recent-events-and-routines-into-the-main-session.md)。Decision 項 1（使用量は Pi のセッションの記録だけから拾う）の夜の整理に要約係も含める。使いみちの区分は増やさない。

- Superseded by（一部）: [ADR-0150 backend の metrics にモデル別の使用量の累計と Claude の枠の使用率を出す](0150-expose-model-usage-totals-and-claude-limits-in-metrics.md)（項 3 の読み手の制限のうち、metrics の累計だけ。日計は変えない）
- Supersedes（一部）: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)（Context の「トークン数と料金は出さない」だけ）
- Related: [ADR-0112 人とエージェントに見せる時刻は配置の時間帯で描き、保存と部品の間の時刻は変えない](0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)（Decision 項 5（見せる日付は、配置の時間帯の日付にする））
- Related: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md)

## References

以下は 2026-12-28 に確認した。

- `deploy/kubernetes/components/backup/cronjob.yaml` の `sqlite` と `archive`、同じディレクトリの `archive.sh` の `state.tar.gz` 作成処理（DB と HOME を写す順序）
- [sandbox 向けの口の仕様「ターンの終わり」](../sandbox-api.md#ターンの終わり)・[「使用量」](../sandbox-api.md#使用量)、[backend の仕様「使用量」](../backend.md#使用量)、[UI 向けの API の仕様「使用量」](../ui-api.md#使用量)
- `packages/runner/src/` の `runner.ts` の `Runner.control`、`night.ts` の `Night.run`、`memory-reads.ts` の `NIGHT_REFLECTION`、`pi.ts` の `nightManager`、`subagents.ts` の `SubAgents.open`、`memory-eval.ts` の `SessionManager.inMemory`（セッションの範囲、振り返りの印と夜の再試行）
- npm `@earendil-works/pi-coding-agent` 1.11.0 の `dist/core/agent-session.js` の `_prepareRetry`・`_runDefaultCompaction`、`dist/core/compaction/compaction.js` の `completeSummarization`・`compact`、`dist/core/session-manager.js` の `appendMessage`・`appendCompaction`（再試行と記録の単位）
- npm `@earendil-works/pi-ai` 1.11.0 の `dist/providers/all.js` の `getBuiltinModels`（`anthropic` の一覧）、`dist/models.js` の `calculateCost`、`getModels("openai")` の `gpt-5.4` の `cost.tiers`、`dist/utils/openrouter-cost.js` の `applyOpenRouterReportedCost`（割増と合計の上書き）
- npm `pi-claude-bridge` 0.13.4 の `src/models.ts` の `buildModels`、`src/index.ts` の `processStreamEvent`・`processAssistantMessage`・`consumeQuery`、`src/usage.ts` の `updateUsage`（単価と、再試行で 4 種の数を加算せず更新すること）
