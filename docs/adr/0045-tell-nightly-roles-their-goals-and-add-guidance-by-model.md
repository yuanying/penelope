# 0045. 夜のプロンプトは目的を伝え、印の付いたモデルだけに手順を足す

- Date: 2026-11-20
- Status: Accepted（項 2 は未実装。一部を [ADR-0059](0059-keep-topics-current-and-review-large-topics-first.md)・[ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)・[ADR-0153](0153-stop-tool-loops-for-marked-models.md)・[ADR-0160](0160-keep-who-did-or-said-what-in-memory.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え）

## Context

振り返りの入力は、セッションが終わること、翌日が記憶から始まること、整理係が続くことを伝えるが、翌日の自分が何をできるようになるべきかは伝えない。整理係には記憶が見つかり最新であるという目的を伝える一方、夜の働き方にモデルごとの違いはない。

記憶について目的だけを示すと、何を残し、どう確かめるかをモデルに任せられる。一方、Anthropic の記憶の評価では、古いモデルに記憶を読むことと仮説を確かめることを明示してスコアが改善した例があり、新しいモデルは同じ手順を言わなくても行っていた。penelope で同じ効果が出ると仮定せず、共通の目的で足りないモデルだけを対象にする。

## Decision

### 1. 夜の各係に共通の事実と目的を渡す

振り返りのターンの入力と、照合係・整理係のシステムプロンプトでは、役目・環境・資料の所在に加え、その段の結果が何に役立つかを伝える。既定では、目的を果たすためのやり方はエージェントに任せる。根拠となる記録の所在と目的を伝えることは、記録に書かれた文を手順として渡すこととは異なる。

### 2. 共通の本文で足りないモデルだけに手順の層を足す

共通の本文を先に使い、特定のモデルだけで夜の振り返り・照合・整理が浅いと分かったときは、モデルカタログの該当エントリにオーナーが手で印を付けられるようにする。印のあるモデルにだけ、共通の本文に手順の層を加える。モデルごとの別の本文は持たない。印が無ければ共通の本文だけを使う。共通の本文で十分に働くと確かめられたモデルからは印を外す。

この ADR が決める例外は、夜の振り返りの入力と照合係・整理係のシステムプロンプトに限る。日中の本体システムプロンプトへの適用は [ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md) が決める。日中のターンの入力、サブエージェントのプロンプト、ツールの説明には広げない。仕組みで守る線を手順の層に移さない。印は選ばれたモデルのプロンプトだけを変え、夜のモデルの選択には関与しない。

> [ADR-0153](0153-stop-tool-loops-for-marked-models.md) で、同じ印を使って夜のターンでもツールの繰り返しを止める。夜の手順の層の実装とは別であり、モデルの選択には引き続き関与しない。

### 本 ADR で決定しないこと

- 共通の本文と手順の層の文面（委譲先: [runner のプロンプトのファイル](../../packages/runner/src/prompts.ts)）
- 印の名前、形式、読み込み方（委譲先: [モデル設定を扱う runner のコード](../../packages/runner/src/model-settings.ts) とモデルカタログの実装）
- 印を付ける具体的なモデル（委譲先: オーナーによるモデルカタログの運用）

## Consequences

- 何に役立つ記憶かを伝えつつ、すべてのモデルに手順を強制せずに済む。共通の本文の直しが、手順を必要とするモデルにも届く。
- モデルを更新したときは印の要否を見直す手間がかかる。印を付けたままにすると、不要になった手順が判断を狭め、入力も増える。反対に、印が無ければモデルによっては照合や整理が浅いままになる。

## Related ADRs

- Superseded by（一部）: [ADR-0160 日記、トピック、要約に誰が何をしたか、誰の言葉かを残す](0160-keep-who-did-or-said-what-in-memory.md)。Decision 項 1（夜の各係に共通の事実と目的を渡す）に、原本の表示名で照合することを加える。
- Superseded by（一部）: [ADR-0161 整理係が毎晩、記憶の目次を書き、古い話題を見直し、大きいファイルを分ける](0161-index-tidy-and-split-memory-at-night.md)。有効な配置で、Decision 項 1（夜の各係に共通の事実と目的を渡す）に、目次の手本と片付け、分割の指針を加える。

- Related: [ADR-0154 夜に日記を要約し、最近の出来事と習慣を本体のセッションに引き継ぐ](0154-carry-recent-events-and-routines-into-the-main-session.md)。要約係にも目的を伝える。モデル別の手順は足さない。

- Superseded by（一部）: [ADR-0153 印の付いたモデルがツールを呼び続けたら、runner がターンを終える](0153-stop-tool-loops-for-marked-models.md)（Decision 項 2（共通の本文で足りないモデルだけに手順の層を足す）の、印が変えるのはプロンプトだけという点。夜のモデルの選択と手順の層の範囲は変えない）
- Superseded by（一部）: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)（Decision 項 2（共通の本文で足りないモデルだけに手順の層を足す）の、日中のシステムプロンプトには広げない点。夜の方針は変えない）
- Supersedes（一部）: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md) の Decision（プロンプトに書く内容と、手順をプロンプトに書かないという決定）。夜の上記 3 か所だけに目的と条件付きの手順を足し、それ以外の方針は維持する。
- Related: [ADR-0044 夜は記憶を原本と照合してから整理し、週に一度は棚卸しする](0044-check-memory-against-records-before-nightly-organization.md) の Decision 項 2（各段に資料と目的を渡す）と項 5（夜の係にだけ別のモデルを手で選べるようにする）。
- Related: [ADR-0043 モデルと思考の深さはオーナーが設定画面で選ぶ](0043-the-owner-picks-the-model-and-thinking-level-in-the-web-ui.md) の Decision（オーナーが選んだモデルを各ターンで使い、自動では切り替えない）。
- Related: [ADR-0049 配置ごとの目的に沿って記憶を知識ベースに育てる](0049-grow-memory-around-an-instance-purpose.md)（日中と夜の係の記憶の形に時点と根拠の 1 行を加える。モデル別の手順の層は変えない）。
- Related: [ADR-0050 夜は記憶の見取り図を渡し、棚卸しで中身と構成を分けて見直す](0050-organize-memory-with-a-map-and-a-weekly-review.md)（照合係と整理係に伝える目的を、配置ごとの知識づくりに沿って具体化する）。
- Superseded by（一部）: [ADR-0059 トピックには今わかっていることを残し、棚卸しの同順位では大きいものを先に読む](0059-keep-topics-current-and-review-large-topics-first.md)（Decision 項 1（夜の各係に共通の事実と目的を渡す）のうち、整理係に伝える目的に、過ぎた予定・期限と日ごとの確認記録の扱いを加える。モデル別の手順は変えない）。

## References

- [runner のプロンプトのファイル](../../packages/runner/src/prompts.ts) の `reflectionInput`・`curatorSystemPrompt`・`curatorInput`（2026-11-20 確認）: 振り返りと整理係に何を伝えているか。
- Anthropic [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory) の「Steering Claude to write memory」（2026-11-20 確認）: 記憶を持つ目的を伝えることと、古いモデルで手順の明示が効いた比較例。
