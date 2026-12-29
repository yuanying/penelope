# 0153. 印の付いたモデルがツールを呼び続けたら、runner がターンを終える

- Date: 2026-12-29
- Status: Accepted

## Context

ある住人が 1 つのターンで同じ返事を約 300 回送った。

runner の 1 ターンの中で、Pi はモデルの応答にあるツールを実行し、結果を渡して次の応答を求める。ツールを呼び続ける限り、この繰り返しに回数の上限はない。眠りの合図が来ても、待っている入力を外すだけで、今のツールの続きは止まらない。

同じ返事だけを見ても、文面を少しずつ変える連投や、別のツールを交互に呼ぶ繰り返しは止められない。一方、夜の整理のように、1 回の応答で多くのファイルを扱う仕事もある。ツールの総数で一律に打ち切りたくない。

## Decision

### 1. ターンの最初に使うモデルの印を見る

日中の本体、夜の振り返り・照合・整理、サブエージェントの各ターンで、runner が独立に判定する。棚卸しの中身と構成は別のターンであり、サブエージェントも続きを受けるたびに新しいターンになる。

モデルの設定と仕事ごとの指定を適用した後、最初の応答を求める先の provider とモデル ID に `models.json` で `promptGuidance: true` が付いていれば、歯止めを掛ける。オーナーの拡張が登録した仮想モデルは要求ごとに送り先を決める。仮想モデルの名前や前のターンの送り先ではなく、最初の要求の振り分け先を見る。途中で振り分け先が替わっても、判定はそのターンの終わりまで変えない。印がない場合と Claude bridge で始めた場合には、どの上限も掛けない。

印の用途を日中の本体のプロンプトの補強から広げる。モデルの選び方と補強の範囲は変えない。夜やサブエージェントにも歯止めは掛かるが、日中の補強は加えない。上限は runner のコードで決め、設定項目を増やさない。

### 2. 最初は呼び出しを断り、繰り返したらターンを終える

送信とは `reply`・`dm`・`reply_to_agent` の呼び出しを指す。宛先、本文の有無、成否によらず試みを数える。次のどれかに当たれば実行せず、理由をツールのエラーとして返す。初めて断っただけではターンを失敗にしない。

| 数えるもの | 初めて断るとき | 実行せずターンも終えるとき |
| --- | --- | --- |
| 同じ送信の連続 | 3 回目 | 続けて同じ送信をした 4 回目 |
| 送信以外の同じ呼び出しの連続 | 5 回目 | 続けて同じ呼び出しをした 6 回目 |
| 送信 3 種の合計 | 21 回目 | その次の送信。種類や引数が違っても終える |

- モデルが直接呼ぶツールを、Pi の引数検証を通った時点で、応答に並んだ順に 1 件ずつ数える。並列実行でも完了順にはよらない。断った分も数え、終了の条件を優先する。たとえば同じ送信が一つの応答に 4 件あれば、最初の 2 件だけを許し、3 件目を断り、4 件目で終える。
- 同じ呼び出しとは、ツール名と検証後の引数の値が同じもの。入れ子も含めてオブジェクトのキーの順は問わない。配列の順、文字列の空白、値の型は区別し、呼び出し ID は比べない。
- 別の呼び出しを挟めば、連続だけを数え直す。送信の合計で断った後も、送信以外の仕事は続けられるが、次の送信を許すわけではない。
- `codemode` はコードを引数に取る 1 回の呼び出しとする。中からの呼び出しを混ぜると、同じコードを繰り返しても連続にならない。中の結果を受け取るのはスクリプトであり、送信 3 種は中から呼べない。`bash` の中のコマンドも送信としては数えない。

日中は、最初の入力や途中の割り込み（steer）・続き（follow-up）で、新しい出来事をモデルに渡したときに、連続と送信の合計を数え直す。それまでの拒否も持ち越さない。新しい依頼には同じ返事や作業が要ることがある。runner が受け取っただけでは、まだその依頼に答えられないので数え直さない。夜とサブエージェントには途中で出来事を渡さない。

### 3. 200 回目の応答で、ツールを実行せずに終える

Pi が確定したアシスタントメッセージを 1 応答とする。エラーとそのやり直しはそれぞれ数える。通信内部の再試行や文脈の圧縮で、会話に応答が出ないものは数えない。新しい出来事が入っても、同じターンの入力を Pi に渡し直しても数え直さない。送信の念押しと畳む前の問いかけも同じターンに含める。

200 回目にはツールで答えられないので、日中は 199 回目の応答が確定したら、そのターンではもう新しい出来事をモデルに渡さず、待っている分も含めて再配送を受ける。

200 回目は、ツールの有無を問わず、その応答でターンを失敗として終える。その応答のツールは一つも実行せず、知らせるための応答も求めない。

### 4. 結果をそろえてから止め、扱った出来事だけを済ませる

終了を決めた呼び出し以降は、同じ応答の別のツールも実行しない。それより前に許した呼び出しは結果を待つ。断った分にも同じ ID のエラー結果を付ける。日中は通常どおりターンの終わりを記録し、次の要求で終わったターンとして畳めるようにする。畳み込みを切っていても対は残る。

一部のツールに終了を指示しても Pi は止まらない。応答の処理を終えるだけでも、セッションが待っている入力や自動再試行で続きを始める。そこで、全件の結果がそろった時点で応答の処理とセッションの今回の実行を両方止める。セッション自体は閉じない。

最後の応答自体は正常でも、runner は終了を決めた理由をターンに保持し、結果を `failed` として報告する。理由はどの上限に達したかが分かる 1 行にし、引数や本文は載せない。送信の念押しも畳む前の問いかけも新たに行わない。眠りの要求そのものを終了条件にはしない。

- 日中は、同じ繰り返しに戻らないよう、扱った出来事は ack する。待っている入力や作りかけの入力はこのターンで渡し直さず、きっかけと ack から外し、backend からの再配送を受ける。
- サブエージェントは失敗の理由を本体に知らせ、続きを待つ。夜は該当する段の失敗とし、後の段とセッションの切り替えを試みる。夜の制御イベントを ack する条件は変えない。

### 本 ADR で決定しないこと

- 印を付けるモデルと、繰り返しの原因の調査（委譲先: 配置のオーナー）。
- 断るときの文面（委譲先: runner のツール実行前の判定）。

## Consequences

- 連投を止めつつ、最初の拒否を受けて別のやり方に替えられる。同じ応答に繰り返しが並べば、モデルが拒否を読む前に終わることもある。すでに送った返事や変更したファイルは元に戻さない。
- 長い正当な作業も失敗になり得る。印を共用するので、補強と歯止めを別々には選べない。スクリプト内の繰り返しや外への送信全般を制限する仕組みではない。
- 待っていた出来事は再配送まで遅れるが、読んでいない依頼を済ませたことにはしない。

## Related ADRs

- Supersedes（一部）: [ADR-0045 夜のプロンプトは目的を伝え、印の付いたモデルだけに手順を足す](0045-tell-nightly-roles-their-goals-and-add-guidance-by-model.md) の Decision 項 2（共通の本文で足りないモデルだけに手順の層を足す）の、印が変えるのはプロンプトだけという点。夜の手順の層には手を加えない。
- Supersedes（一部）: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md) の Decision 項 2（日中の補強はオーナーが印を付けたモデルだけに渡す）の、印の用途。日中の補強の範囲は変えない。
- Related: [ADR-0110 サブエージェントのセッションにもオーナーの拡張を読み込む](0110-load-owner-extensions-in-sub-agent-sessions.md)、[ADR-0149 サブエージェントのモデルはオーナーが既定を選び、本体が仕事ごとに替えられる](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md)
- Related: [ADR-0062 本体とサブエージェントに Pi の codemode を加える](0062-add-codemode-to-main-and-sub-agent-sessions.md)、[ADR-0147 溜まった割り込みはまとめて渡し、眠りの合図が来たら起きてから渡す](0147-drain-waiting-inputs-together-and-defer-them-on-sleep.md)
- Related: [ADR-0038 活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md)、[ADR-0060 答える口は出来事が持ち、送信を試みなければ一度だけ知らせる](0060-answer-through-the-event-source.md)
- Related: [ADR-0015 終わったターンは、モデルに送る直前に機械的に畳み、セッションの記録は書き換えない](0015-fold-ended-turns-before-they-are-sent.md)、[ADR-0077 畳んだターンのツール呼び出しを、呼び出しと結果の組で残す](0077-keep-folded-tool-calls-as-tool-messages.md)

## References

いずれも 2026-12-29 確認。

- 運用担当者が確認したターンの送信記録（非公開）。
- runner の [`readPromptGuidance`](../../packages/runner/src/model-catalog.ts)、[`TurnModels.prepare`・`applySubAgent`](../../packages/runner/src/model-settings.ts)、[`promptGuidanceExtension`](../../packages/runner/src/prompt-guidance.ts)。印の単位と日中の補強。Pi の `AgentSession._installAgentRequestProjection` はセッションに仮想モデルを残し、`agent.prepareRequest` の戻り値に振り分け先を載せる。
- [`openSession`](../../packages/runner/src/pi.ts)、[`backendTools`](../../packages/runner/src/tools.ts)、[`runner.test.ts` の `codemode cannot send replies that would be lost from the folded context`](../../packages/runner/test/runner.test.ts)。セッションの共通の入口と送信 3 種の `model-only` 指定。
- [`@earendil-works/pi-agent-core` 1.11.0](https://www.npmjs.com/package/@earendil-works/pi-agent-core/v/1.11.0) の `dist/agent-loop.js` の `runLoop`・`prepareToolCall`・`executeToolCallsParallel`・`shouldTerminateToolBatch`。応答の `message_end` の後、並列でも `beforeToolCall` まで順に進む。`terminate` は全部の結果に付いたときだけ効く。
- [`@earendil-works/pi-coding-agent` 1.11.0](https://www.npmjs.com/package/@earendil-works/pi-coding-agent/v/1.11.0) の `dist/core/agent-session.js` の `AgentSession._executeNestedToolCall`・`_installAgentRequestProjection`・`_startRun`・`_handlePostAgentRun`・`abort`。入れ子は別経路。`agent.finishTurn` の `end` だけではセッションが待ち行列から続ける。
- [模擬モデルの `fakeRuntime`](../../packages/runner/test/fake-model.ts) と `openSession` で、1 応答に実行と拒否を混ぜ、steer を待たせて確認した。Pi の `agent.finishTurn` の処理を保ち、そこで `session.abort()` を呼んで `{ action: "end" }` を返すと、次の応答は始まらず、待つ入力と全件の結果が残った。`abort()` は実行が終わるのを待つため、`finishTurn` の中では完了を待たない。
- [`Runner.turnOf`・`outcome`・`control`](../../packages/runner/src/runner.ts)、[`DayTurn.observe`・`deferred`](../../packages/runner/src/day-turn.ts)、[`Queue.take`](../../packages/backend/src/queue.ts)。最後の応答からの判定、入力の `message_start` と処理待ちの区別、再配送。
- [`foldTurns`・`foldExtension`](../../packages/runner/src/fold.ts)、[`SubAgents.run`](../../packages/runner/src/subagents.ts)、[`Night.run`・`worker`・`stageOf`](../../packages/runner/src/night.ts)。日中の終了の印、失敗の知らせと夜の段の扱い。
