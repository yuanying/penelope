# 0129. 今日のうちにまた使う情報を地の文に残すよう、共通のプロンプトで例を挙げて伝える

- Date: 2026-12-14
- Status: Accepted（Decision 項 1（ツールで読んだ内容を残す場所）のうち、skill と記憶の `read` も地の文だけが残るという前提を [ADR-0135](0135-keep-skill-and-memory-reads-in-folded-turns.md) で置き換え）

## Context

日中の本体セッションで畳み込みが有効なとき、runner は終わったターンを短くしてモデルに送り直す。返事以外のツールの出力は定型文に替わる。たとえば、ファイルを読んだことは分かっても、そこで見つけた数値は次のターンのツール結果からは読み取れない。

エージェントが思考やツール呼び出しとは別に書く文を「地の文」と呼ぶ。地の文は畳んでも残り、返事としては送られない。システムプロンプトは何が残るかを説明するが、後で使う数値をターンが終わる前に地の文に書いておくようには伝えていない。すでに地の文があれば、そこに数値がなくても、runner は畳む前に書き足すよう頼まない。

## Decision

日中の本体で畳み込みが有効なときは、全モデルに共通のシステムプロンプトで、畳み込みの説明に次の内容を加える。

- ツールで読んだ内容を、今日の残りのターンで自分が参照できるように残す場所は、地の文だけである。
- 今日のうちにまた使うものは、ターンが終わる前に地の文に書いておく。出力を丸ごと写すのではなく、後の作業に使う事実、名前、数、パスなどを例に挙げる。

何を残すかはエージェントが決める。例に挙げた項目を必須にせず、例にないものも残せる。共通ベースに書き方の指示を加えるのは、畳み込みで見えなくなる出力のうち、今日また使う情報を残すために限る。眠った後の新しいセッションに引き継ぐものは、引き続き `/memory` に書く。

### 本 ADR で決定しないこと

- 畳んだターンに残す内容と畳む前に頼む条件（委譲先: ADR-0015 の Decision 項 1（終わったターンを、送る直前に畳む）と項 3（地の文の無いターンにだけ、畳む前に一度だけ頼む）、その一部を置き換えた ADR-0077 と ADR-0071）
- モデルに補強の印を付ける基準（委譲先: ADR-0117 の Decision 項 2（日中の補強はオーナーが印を付けたモデルだけに渡す））

## Consequences

- すでに地の文を書いたターンでも、モデルの呼び出しを増やさずに、後で読み直せる形で必要な情報を残すよう促せる。
- 共通ベースが長くなり、地の文に残した分だけ後のターンの入力も増える。後で何が要るかを見誤れば、読み直しは必要になる。

## Alternatives Considered

- **共通ベースには地の文が残るという事実だけを書き、例は日中の補強層に置く。** 補強層はオーナーが印を付けたモデルにしか渡らない。印のない GPT 系のモデルにも同じ例を伝えたいので採らない。
- **畳む前の頼み（`foldAskInput`）を全ターンに広げる。** すでに必要なことを書いたターンにも、頼みに答えるためのモデル呼び出しが 1 回増える。

## Related ADRs

- Superseded by（一部）: [ADR-0135 畳んだターンに skill と記憶の `read` の結果を残す](0135-keep-skill-and-memory-reads-in-folded-turns.md)（Decision 項 1（ツールで読んだ内容を残す場所）のうち、skill と記憶の `read` も地の文だけが残るという前提）
- Supersedes（一部）: [ADR-0015 終わったターンは、モデルに送る直前に機械的に畳み、セッションの記録は書き換えない](0015-fold-ended-turns-before-they-are-sent.md) の Decision 項 2（畳まれることを、事実としてシステムプロンプトに書く）のうち、事実だけを 1 文で書き、何を残すべきかの指図は書かない点。
- Supersedes（一部）: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md) の Decision 項 3（書き方の規則、手順、出来事ごとの扱いは共通ベースに書かない）に、今日のうちにまた使う情報を地の文に残す指示と例だけを例外として認める。
- Related: [ADR-0071 ツールを呼ばず地の文も無く終わったターンには、畳む前の頼みを送らない](0071-skip-the-fold-request-after-turns-without-tools.md)
- Related: [ADR-0077 畳んだターンのツール呼び出しを、呼び出しと結果の組で残す](0077-keep-folded-tool-calls-as-tool-messages.md)
- Related: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)

## References

- [変更前の `prompts.ts`](https://github.com/yuanying/penelope/blob/6483ed099f4c56d52dbc83f9be6f52a6c837d42a/packages/runner/src/prompts.ts) の `systemPrompt`・`FOLDING`・`foldAskInput`（2026-12-14 確認）: 畳み込みの説明、地の文と返事の違い、次のセッションの記憶、畳む前の頼み。
- [`fold.ts`](../../packages/runner/src/fold.ts) の `foldTurn` と [`runner.ts`](../../packages/runner/src/runner.ts) の `Runner.turnOf`・`Runner.ask`（2026-12-14 確認）: 地の文とツール結果の扱い、畳む前にもう一度モデルを呼ぶ条件。
- [`prompt-guidance.ts`](../../packages/runner/src/prompt-guidance.ts) の `promptGuidanceExtension`（2026-12-14 確認）: 日中の補強層を渡すモデルの判定。
