# 0083. ターンの途中経過は個人のページの活動の記録で流す

- Date: 2026-11-28
- Status: Accepted

## Context

runner は、思考や地の文がまとまり、ツールの呼び出しや実行が終わるたびに、そのブロックを backend に届ける。backend はブロックを活動の記録に残すが、個人のページではターンの詳細を読み直さないと続きが見えない。オーナーはターンが進んでいる間にも、その中身を順に読みたい。

## Decision

### 1. 記録に残るブロックを、その配置のオーナーだけに届ける

- 個人のページの活動の記録を開いている間、思考・地の文・ツールの呼び出しと結果を、backend が記録に受け入れたブロックの順に届ける。トークンごとの配信にはせず、ツールの出力の上限も記録と揃える。
- 届かなかったブロックは、記録に残っている間はそこから補う。既に表示したブロックは再表示しない。配信先が無くても記録し、配信の遅れや切断で runner の受け取りを止めない。
- 思考・地の文・ツールの引数と結果も活動の記録として扱う。その配置の有効なオーナーセッションが無ければ配信しない。既に開いた接続も失効したまま配信を続けない。
- 家へ途中経過の中身は渡さない。家から開くのは個人のページへのリンクであり、会話の要約の流れは復活させない。

### 本 ADR で決定しないこと

- 配信の形式、つなぎ直しで使う位置、画面とリンクのパス（委譲先: [UI 向けの API の仕様書](../ui-api.md#活動の記録)）。

## Consequences

- オーナーはターンの終了を待たずに、活動の記録で何をしているかを追える。表示はブロックが閉じた時点までで、書きかけの思考や実行中のコマンドの出力は表示しない。
- 活動の記録を開いているブラウザは接続を一つ維持し、ツールの結果の本文も受け取る。保持期間を過ぎたブロックは、つなぎ直しても補えない。

## Alternatives Considered

- **ターン詳細を定期的に取り直す**: 簡単に試せるが、新しいブロックがない間も同じターンの内容を繰り返し読み、結果本文は別に取る。記録されたブロックを追加分だけ届ける方を選ぶ。

## Related ADRs

- Related: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) の Decision 項 4（記録は、1 行の要約と流れの 2 段で持ち、期間で消す）。
- Related: [ADR-0079 会話する配置は家に住み、承認は家で答え、個人のページは家から開く](0079-open-resident-pages-from-the-house.md) の Decision 項 1（個人のページには、オーナーが扱う設定と記録を残す）と項 2（個人のページは従来どおり、その配置でオーナーを確かめる）。

## References

- [`packages/runner/src/activities.ts`](../../packages/runner/src/activities.ts) の `TurnRecorder.handle` と `toolOutput`（2026-11-28 確認）。ブロックが閉じたときに送る。ツールの出力は 16,000 文字で打ち切り、残りの文字数を添える。
- [`packages/backend/src/conversation.ts`](../../packages/backend/src/conversation.ts) の `Conversation.activities` と [`packages/backend/src/record.ts`](../../packages/backend/src/record.ts) の `ActivityRecord.turn`（2026-11-28 確認）。途中経過を SQLite に残し、記録はそのブロックを順に読む。
- [UI 向けの API の仕様書](../ui-api.md) の「活動の記録」と [`packages/web/src/ui/RecordDetail.tsx`](../../packages/web/src/ui/RecordDetail.tsx) の `RecordDetail`（2026-11-28 確認）。ターン詳細は開いたときに読み込む。
