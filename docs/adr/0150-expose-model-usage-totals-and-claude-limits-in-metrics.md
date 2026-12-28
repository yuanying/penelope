# 0150. backend の metrics にモデル別の使用量の累計と Claude の枠の使用率を出す

- Date: 2026-12-28
- Status: Accepted（未実装）

## Context

住人が自分たちで使いすぎに気付けるようにしたい。個人のページの日計はオーナーしか読めない。
backend の metrics は住人の sandbox からも読めるが、使用量について分かるのは本体の最後のコンテキストの大きさだけである。

日計は 1 年で消え、初めて読むセッションは先頭から取り込む。日計を足して増分を見ると、期限切れで値が減り、過去の取り込みが今の使用量に見える。
また、トークンのドル換算は API の単価による目安で、Claude の定額の契約の残りは分からない。Claude bridge は、Claude Code から枠の情報を受け取ると、Pi に応答のヘッダとして渡す。

## Decision

対象は 1 配置の runner が拾う使用量と Claude の枠、backend の metrics である。

### 1. 日計と別に、計測を始めてからの使用量を数える

- 日計と同じ報告を使い、モデル・使いみち・種類ごとにトークン数とドル換算額の累計を出す。単価なしの分はトークンだけを足す。
- 境目は返事を記録した時刻で決める。計測開始前の分は後から届いても入れない。開始時刻は累計と一緒に残し、再起動や復元で決め直さない。
- 日計と累計で受領の記録を共有し、受領と両方の加算を一緒に確定する。受領から 30 日間は同じ報告 ID を二度足さない。日計や受領の記録が期限で消えても、累計は減らさない。

### 2. Claude の枠は、使ったときに分かった分だけを出す

- runner は本体・サブエージェント・夜の係で bridge から受けた 5 時間と週の枠を backend に知らせる。測るための問い合わせや新たな資格情報は要らない。
- 枠ごとに最後に観測した有効な使用率とリセット時刻を対で出す。古い報告で巻き戻さず、期限を過ぎたら出さない。次の応答で更新できる一時的な値なので永続化しない。
- 枠は住人別でなくアカウント単位として扱う。同じアカウントを使う住人が見た値は、枠ごとに最大値を読み、足さない。

### 3. 使用量の累計と枠は sandbox からも読めるようにする

- ADR-0148 の Decision 項 3（日計はオーナーだけに見せ、記録の失敗で会話を止めない）の読み手の制限を、累計に限って置き換える。日計と個人のページは引き続きオーナーだけに見せる。
- ADR-0072 の Decision 項 1（backend は、数だけの metrics を出す）の「数だけ」をこの範囲で置き換える。数にモデル ID・使いみち・種類・枠のラベルを許す。系列数に上限を設ける。会話、記憶、出来事の中身、鍵、アカウント ID は出さない。
- metrics の待ち受けは設定時だけ開き、Ingress に載せない。認証は置かない。Pod のこのポートに届く者、住人自身の sandbox、収集先の Prometheus を読める者に見せてよい。
- 報告には sandbox の認証を要する。認証できない報告は断る。値が分からないときは 0 で補わない。観測や送信に失敗しても、ターンの終わり、記憶のコミット、出来事の受け取りを止めない。

### 本 ADR で決定しないこと

- 系列名とラベル、保存と移行（委譲先: backend の仕様「metrics」「使用量」）
- 枠を拾う場所、値の検査と報告の形式（委譲先: sandbox 向けの口の仕様「Claude の枠」）

## Consequences

- Prometheus を読める住人は、どのモデルにどれだけ使ったかと、契約の枠をどこまで使ったかを別々に確かめられる。オーナーのログインを渡す必要はない。一方、metrics の読み手にはモデルの選択と使用の増減が分かる。
- 遅れて届いた使用量は受領時に増える。計測前の使用量は個人のページで見る。系列数の上限を超えたモデルは個別に見分けられない。受領の記録を無期限には持たない。受領から 30 日を過ぎて ID が消えた後の再送は、日計と同様に累計でも二重になり得る。
- bridge が値を返さなければ、期限までは前の値が残る。backend の再起動後は次の報告まで枠が見えない。値が無いことは、枠が空いていることを意味しない。

## Related ADRs

- Supersedes（一部）: [ADR-0072 backend は数だけの metrics を別の待ち受けに出し、backup は眠りが済んだ時刻と比べて始める](0072-number-only-metrics-and-backups-after-sleep.md)（項 1 と「守る対象と、失敗したときの倒し方」の「数だけ」。待ち受けと backup は変えない）
- Supersedes（一部）: [ADR-0148 個人のページにモデルの使用量とドル換算の目安を日ごとに出す](0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md)（項 3 の読み手の制限のうち、metrics の累計だけ）
- Related: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md)

## References

以下は 2026-12-28 に確認した。

- [backend の仕様「metrics」](../backend.md#metrics)・[「使用量」](../backend.md#使用量)、[Pod の形「待ち受け」](../pod.md#待ち受け)、`packages/backend/src/metrics.ts` の `metricsHandler`、`app.ts` の `startBackend`（既存の系列と到達範囲）
- `packages/backend/src/usage.ts` の `Usage.record`・`Usage.prune`、`db.ts` の `MIGRATIONS`・`migrate`、`packages/runner/src/usage.ts` の `collectUsage`（受領・期限・取り込みと再送）
- [sandbox 向けの口の仕様「Claude の枠」](../sandbox-api.md#claude-の枠)、`packages/runner/src/` の `pi.ts` の `openSession`、`runner.ts` の `Runner.openMainSession`、`subagents.ts` の `SubAgents.open`、`night.ts` の `Night.worker`、`memory-eval.ts` の `SessionManager.inMemory`（セッション共通の拡張の読み込みと評価用の例外）
- npm `pi-claude-bridge` 0.13.4 の `src/index.ts` の `consumeQuery`・`reportHeldRateLimit` と `src/rate-limit.ts` の `rateLimitResponse`、`@earendil-works/pi-coding-agent` 1.11.0 の `dist/core/sdk.js` の `handleProviderResponse` と `dist/core/extensions/runner.js` の `createContext`（通知経路。実際の契約で値が届くことまでは確認していない）
- Prometheus [Metric and label naming](https://prometheus.io/docs/practices/naming/) と [Exposition formats](https://prometheus.io/docs/instrumenting/exposition_formats/)（単位、系列数、ラベルの表記）
