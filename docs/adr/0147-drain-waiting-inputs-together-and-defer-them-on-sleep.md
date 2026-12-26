# 0147. 溜まった割り込みはまとめて渡し、眠りの合図が来たら起きてから渡す

- Date: 2026-12-26
- Status: Accepted

## Context

本体の日中のターンでは、runner がモデルの応答中も出来事を受け取る。すぐ渡す出来事は、応答とその道具の後に割り込む入力（steer）になる。まとめて渡す出来事だけが届いたときは、道具も割り込みも続かなくなったときに渡す入力（follow-up）になる。どちらも同じターンに入る。

部屋の発言はすぐ渡す出来事である。これまで Pi は、別々に届いた割り込みをモデルの呼び出し 1 回に 1 つずつ渡していた。応答中に発言がいくつも届くと、次の応答も古い発言だけを見て書く。会話が終わっても古い発言への返事が続いた。follow-up も同じく 1 つずつ渡していた。

眠りを求めると、backend は新しい出来事の配送を止め、夜の切り替えを始める制御イベントを runner に渡す。切り替えはターンが終わるまで始まらない。runner が受け取った分をすべて今のターンに入れていたため、溜まった入力を処理する間、眠りも待たされた。

## Decision

本体の日中のターンに適用する。受信元によって扱いを変えない。

### 1. 同じ種類の入力は待っている分を一度に渡す

- 次に割り込めるとき、待っている steer をすべてモデルの 1 回の呼び出しに入れる。follow-up も、渡す番になったら待っている分をすべて 1 回に入れる。まとめるために待ち時間を設けない。
- steer と follow-up の順番は変えない。どの出来事に答えるかはエージェントが決める。

### 2. 眠りの合図が来たら、まだ渡していない入力を今のターンに加えない

- オーナーが寝かせたときも、本体が `sleep` を呼んだときも、backend が眠気の限界で寝かせたときも、runner が制御イベントを受け取った時点を境にする。
- すでに始めた応答や道具は中断しない。道具の結果を受けた続きも今のターンで行う。次の応答のために Pi が取り出した入力は、その応答に含める。
- まだ待っている steer と follow-up は、入力を作っている途中のものも含めて、今のターンのきっかけにも、答えを促す念押しの対象にもしない。済んだと知らせず、起きてから backend が渡し直すものを受け取る。runner が別に持ち越して二度渡すことはしない。
- まだターンを始めずに待っている出来事は別である。制御イベントより前に並んでいる分は、切り替えの前にまとめて 1 ターンにする。

### 本 ADR で決定しないこと

- どの出来事をすぐ渡し、どれをまとめて渡すか（委譲先: 出来事の仕様書「いつ渡すか」）
- 渡し直す条件と間隔（委譲先: sandbox 向けの口の仕様書「出来事を取る」）

## Consequences

- 同じ応答を待つ間に進んだ会話を、最新の発言まで見て答えられる。一方で、1 回の呼び出しに入る入力は長くなる。
- 溜まった入力に答え終わるまで眠りを待たせずに済む。道具が続く間は、切り替えまでの時間に上限はない。
- 眠りの前に届いた知らせでも、読むのは起きてからになることがある。短い眠りでは、起きても渡し直しの時刻まで待つ。

## Alternatives Considered

- **1 つずつ渡す**。会話がモデルの応答より速い間、最新の発言までの遅れが広がる。
- **制御イベントでターンを中断する**。進行中の道具も止めてしまい、結果を受けて仕事を終えられない。
- **残りを捨てる**。部屋の発言に限らず、まだ読んでいない依頼や仕事の終わりの知らせまで失う。

## Related ADRs

- Supersedes（一部）: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md) の Decision 項 3（起きていない間は、出来事を渡さない）のうち、眠りを求める前に runner が受け取った分をすべて切り替えの前に扱う点。
- Related: [ADR-0002 出来事は取り込み口 1 つの待ち行列に入れ、sandbox の runner が取りにいく](0002-one-intake-and-a-runner-that-pulls-events.md) の Decision 項 4（runner が取りにいく）と項 5（失敗したときの倒し方）。途中の入力の渡し方を具体化し、済んでいない出来事は同じ待ち行列から渡し直す。
- Related: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md) の Decision 項 3（部屋の発言と入室は、同じ部屋の起きているエージェントに `now` で届く）。家からの配送は変えない。
- Related: [ADR-0139 オーナーは自分のエージェントを部屋へ移し、寝かせられる](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md) の Decision 項 5（寝かせる要求は起床と同じ道で届け、backend が成否を決める）。眠りの入口と今のターンを中断しない点は変えない。

## References

- `@earendil-works/pi-coding-agent` 1.10.0 の `dist/core/settings-defaults.js` の `SETTINGS_DEFAULTS` と `@earendil-works/pi-agent-core` 1.10.0 の `dist/agent.js` の `PendingMessageQueue.drain`（2026-12-26 確認）。両方の列の既定と、次の呼び出しに渡す範囲。
- `packages/runner/src/runner.ts` の `Runner.deliver`・`Runner.turnOf`・`Runner.work` と `packages/runner/test/runner.test.ts` の `after a reload the next model call sees all waiting steers and only the latest view`・`sleep finishes the tool continuation but leaves waiting steers and follow-ups out of the turn`（2026-12-26 確認）。変更前の挙動を再現し、変更後の入力と切り替えの順を確認した。
- `packages/backend/src/sleep.ts` の `Sleep.beginSleep` と `packages/backend/src/queue.ts` の `Queue.take`・`Queue.sleepGate`（2026-12-26 確認）。制御イベントと未処理分の再配送。
- [出来事の仕様書「いつ渡すか」](../events.md#いつ渡すか)・[sandbox 向けの口の仕様書「出来事を取る」](../sandbox-api.md#出来事を取る)（2026-12-26 確認）。
