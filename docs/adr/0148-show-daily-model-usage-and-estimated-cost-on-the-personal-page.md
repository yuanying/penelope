# 0148. 個人のページにモデルの使用量とドル換算の目安を日ごとに出す

- Date: 2026-12-28
- Status: Accepted（未実装）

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

### 1. 返事が終わった日の使用量を、モデルと使いみちに分ける

- 配置の時間帯で日を区切る。ターンの成否や出来事の受け取りとは別に、使用量が分かる試行をそれぞれ一度数える。中断ややり直し前の分も含める。
- 使いみちは日中のターン、サブエージェント、夜の整理、畳み込みの 4 つ。夜の整理には振り返り・照合係・整理係を含める。
  Pi が文脈を要約する呼び出しは、どのセッションでも畳み込みに数える。記憶の評価用の呼び出しは数えない。
- runner が自分のセッションに残る過去の分も一度だけ取り込む。本体の記録では過去の振り返りを切り分けず、日中のターンに数える。
  取り込みと新しい記録の範囲を重ねない。
- runner は再起動しても同じ報告を同じ ID で送り直す。backend は日計の加算と同時に報告 ID を記録し、受領から 30 日間は同じ報告を二度足さない。ほかの報告が届いていることを受領の条件にしない。

### 2. 額は API の単価で換算し、記録した後は変えない

- トークン数もドル額も 4 種類の内訳を足す。提供元の請求額は使わない。額は小数のまま足し、表示するときだけ丸める。
- 使ったときの単価で換算する。Claude bridge は定額の枠で動くため、登録単価の代わりに Pi 同梱の Anthropic の一覧から同じ ID の API 単価を使う。Claude の額も請求額ではない。
- 例外は、額が 0 で残っている Claude bridge の過去の分だけとする。当時の API 単価が記録に無いため、取り込むときの一覧の単価で一度だけ換算する。以後は一覧が変わっても換算し直さない。
- 換算に使う単価がすべて 0、または分からない場合は「単価なし」とする。Claude bridge で同じ ID が見つからないときも、似たモデルの単価は使わない。単価なしの分もトークンに数え、額からは除き、除いた量を示す。
- 個人のページの「使用量」で、額とトークンを同じ日付で上下に並べる。期間の合計を残したまま、選んだ日の内訳も見られるようにする。

### 3. 日計はオーナーだけに見せ、記録の失敗で会話を止めない

- backend の SQLite に、日・モデル・使いみちごとの合計だけを 1 年残す。個々の返事は残さない。読めるのは配置のオーナーのログインを確かめた UI の口だけとし、sandbox に集計結果を返さない。
- 使用量の報告には通常の sandbox の認証を要する。認証できなければ読み書きとも断る。会話の中身や鍵を使用量の報告やログに出さない。読めない記録の中身も例外にしない。
- 会話は過去の取り込みや送信の完了を待たずに続ける。使用量を残せなくても、ターンの終わり、記憶のコミット、出来事の受け取りは断らない。

### 本 ADR で決定しないこと

- 送信の単位、再送と過去の取り込みの境目（委譲先: sandbox 向けの口の仕様「使用量」）
- 表と移行、期限の扱い（委譲先: backend の仕様「使用量」）
- 期間の選択肢、内訳と少額の表示（委譲先: UI 向けの API の仕様「使用量」）

## Consequences

- キャッシュ読みが増えてトークンが増えた日と、額も増えた日を見分けられる。単価の訂正で以前見た日計は動かない。
- 長い文脈の割増は 1 回の入力ごとに決まる。例えば入力が 272,000 トークンを超えると割増になるモデルでは、日計だけから割増を計算し直せない。過去の単価の誤りも直せないことを受け入れる。
- バックアップは backend の DB を写してから runner の HOME を写す。復元で両者の時点がずれても後続の報告は止まらない。ただし、日計にも送信待ちにも残らない分は欠ける。復元で別の ID が付いた分や、受領の記録が消えた後の再送は二重になり得る。目安の数字なので、このずれを受け入れる。
- 未送信の分は画面に出ない。過去に残らなかった試行や、使用量が返らなかった分は復元できない。過去の夜の整理は振り返りの分だけ少なく見える。

## Alternatives Considered

- 報告に連続番号を振り、最後に受けた番号だけを残す案では、古い DB を復元すると、runner がすでに消した番号を待ち続ける。逆に HOME が古いと、新しい報告に受領済みの番号が付き、記録されないまま成功が返る。
- ターンの終わりに使用量を付ける案では、途中で runner が落ちて終わりを送れないターンと、モデルの切り替えに伴う要約を拾いにくい。過去の分を送るためにも別の口が要る。
- Pi のセッションだけから新しい分も拾う案では、要約の途中で失敗し、やり直した試行の使用量が残らない。複数の返事を合算した要約が日をまたいでも分けられない。

## Related ADRs

- Supersedes（一部）: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)（Context の「トークン数と料金は出さない」だけ）
- Related: [ADR-0112 人とエージェントに見せる時刻は配置の時間帯で描き、保存と部品の間の時刻は変えない](0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md)（Decision 項 5（見せる日付は、配置の時間帯の日付にする））
- Related: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md)

## References

以下は 2026-12-28 に確認した。

- `deploy/kubernetes/components/backup/cronjob.yaml` の `sqlite` と `archive`、同じディレクトリの `archive.sh` の `state.tar.gz` 作成処理（DB と HOME を写す順序）
- [sandbox 向けの口の仕様「ターンの終わり」](../sandbox-api.md#ターンの終わり)・[「使用量」](../sandbox-api.md#使用量)、[backend の仕様「使用量」](../backend.md#使用量)、[UI 向けの API の仕様「使用量」](../ui-api.md#使用量)
- `packages/runner/src/` の `runner.ts` の `Runner.turnOf`、`night.ts` の `Night.run`、`model-settings.ts` の `TurnModels.switchTo`、`subagents.ts` の `SubAgents.open`、`memory-eval.ts` の `SessionManager.inMemory`（セッションとモデル呼び出しの範囲）
- npm `@earendil-works/pi-coding-agent` 1.11.0 の `dist/core/sdk.js` の `createAgentSession`、`dist/core/agent-session.js` の `_prepareRetry`・`_runDefaultCompaction`、`dist/core/compaction/compaction.js` の `completeSummarization`・`compact`、`dist/core/session-manager.js` の `appendMessage`・`appendCompaction`（再試行と記録の単位）
- npm `@earendil-works/pi-ai` 1.11.0 の `dist/providers/all.js` の `getBuiltinModels`（`anthropic` の一覧）、`dist/models.js` の `calculateCost`、`getModels("openai")` の `gpt-5.4` の `cost.tiers`、`dist/utils/openrouter-cost.js` の `applyOpenRouterReportedCost`（割増と合計の上書き）
- npm `pi-claude-bridge` 0.13.4 の `src/models.ts` の `buildModels`、`src/index.ts` の `recordUsage`、`src/usage.ts` の `updateUsage`（単価と 4 種のトークン数）
