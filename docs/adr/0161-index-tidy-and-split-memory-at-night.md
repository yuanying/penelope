# 0161. 整理係が毎晩、記憶の目次を書き、古い話題を見直し、大きいファイルを分ける

- Date: 2027-01-02
- Status: Accepted（項 2 の片付けと項 3 の分割は未実装）

## Context

本体は新しいセッションで会話の履歴を引き継がない。記憶を探す手がかりの `INDEX.md` も、自分で開くまでは見えない。夜の整理係には各ファイルへのリンク数が渡るが、目次からたどれるかは分からない。互いにリンクした二つのトピックは、どちらも目次に載っていなくてもリンク数がゼロにならない。

整理係が本文をまとめて見直すのは週の棚卸しである。runner は前に対象に選んだ日と大きさから読む範囲を決める。最優先のファイルが一晩の目安を超えると、本文を見直す対象はその 1 ファイルだけになる。分割は構成を見直す仕事の一つで、日々の変更を追う間にどのファイルを分けるかは決まっていない。古い要約を四半期や年にまとめる計画も、月と四半期の決まった名前しか拾わない。

## Decision

目次、片付け、分割を配置ごとに一緒に選ぶ。既定では使わない。以下は有効な配置だけに適用する。無効にすれば従来のプロンプトと夜の整理に戻り、作ったファイルと履歴は残る。最近の出来事を要約するかどうかとは独立に選べる。

### 1. 整理係が目次を書き、本体に一番上だけを渡す

夜の整理係が、トピックと `archive/` の本文を探すための目次を Markdown で書く。1 ファイル 1 行に、リンク、誰の何が今どうなっているかという要点、本文にない言い換えを含む探す言葉を置く。目次が膨らんだら行を削って詰めず、まとまりを下の目次に移す。上には何がその下にあるかをリンクとともに 1 行残す。整理係に手本を一つ渡す。

本体のセッションを開くたび、一番上の `INDEX.md` をシステムプロンプトに入れる。目安は約 8 KB。毎回読む 4 ファイルの約 16 KB と最近の要約の枠には含めない。下の目次や本文は必要なときに開く。サブエージェントと夜の係には目次を自動で展開しない。日中の検索には今ある `rg` を使う。

runner は目次からたどれないファイルと、目安を超えた目次や本文を見取り図に示す。目次の文面と構成は整理係に任せる。runner は移動に伴う参照だけを従来どおり直し、記憶を検査して差し戻さない。

### 2. 整理係が毎晩、見直す本文を選ぶ

一晩の目安は約 100 KB。整理係が見取り図や目次、日記から今夜見るところを選ぶ。見取り図には、最後に整理係が本文を読んだ日を添える。しばらく見直していないものも混ぜるよう伝える。どこをなぜ見たかを活動の記録に 1 行残す。

残す、直す、まとめる、`archive/` に移す、消すのどれにするかは、本文で判断する。読まれた回数を残す理由にせず、読まれないことや古さだけで消さない。好み、約束、未解決のこと、先の予定や今も効く情報は残す。終わった話題はファイルごと移してよい。不要と判断して消したものは Git の履歴に残る。

週の棚卸しは中身と構成の 2 ターンを保つ。中身のターンでその夜の片付けも行い、別の範囲を割り当てない。週の日記から繰り返しを拾い、古い要約をまとめる仕事と、目的に照らして構成全体を見直す仕事は残す。

### 3. 大きな本文は整理の最初に一つずつ分ける

照合の後、整理係が目次を直す前に分ける。分けた先も同じ夜の見取り図に載せるためである。夜の段は増やさない。runner は約 15 KB を超えるトピックと `archive/` の本文から毎晩最大 3 ファイルを選ぶ。日記は分けない。失敗が続く大きなファイルで枠が埋まらないよう、まず未試行のものを大きい順に選び、残りの枠は最後に試した日が古いものから選ぶ。

1 ファイルごとに独立した 1 ターンで、整理係が意味のまとまりを決める。一つの話題なら大きいままでよい。少し書き足すたびに同じ判断を求めず、前回から約 15 KB 増えたら再び候補にする。分けるときは内容を省かず下のファイルに移し、元のパスには要点と下への目次を残す。月や四半期の要約を分けても、まとめる計画にはその下の本文まで含める。期間によらない名前も目次に載せる。

分割の道具は対象の 1 ファイルと新しく作る子に限る。範囲を守れなければ失敗とし、通常の整理の道具で代用しない。子がそろうまで元の本文を置き換えない。失敗した分は次の夜から再び候補にする。分割の失敗は夜の失敗に数えるが、整理の差分基準や棚卸しの成功日を止めない。

### 本 ADR で決定しないこと

- ファイル名、見取り図の数え方、再試行と記録の形式は sandbox 向けの口と backend の仕様に委ねる。設定の指定方法は Kubernetes の配置手順に委ねる。

## Consequences

本体は探す言葉を思い出せなくても、最初の目次から読む先を選べる。一方、セッションの開始時に渡す文が増え、夜に本文を読む費用も増える。下の目次を開かずに見落とすことや、整理係が同じ場所ばかり選ぶことは防ぎきれない。たどれないファイルと長く見直していないものを区別して確かめられる。

## Alternatives Considered

- 各ファイルに決まった書式で要点を持たせて目次を自動生成する案は採らない。話題をどう束ね、どんな別の言葉で探せるようにするかも整理係に任せる。専用の検索ツールも増やさない。
- 一晩の半分を見直した日の古い順に割り当てる案は採らない。今夜まとめて読みたい関連する話題を分断するためである。一巡する期限は保証しない。

## Related ADRs

- Supersedes（一部）: [ADR-0044 夜は記憶を原本と照合してから整理し、週に一度は棚卸しする](0044-check-memory-against-records-before-nightly-organization.md) の Decision 項 1（夜の切り替えを 4 段にする）と項 6（大きな記録は、1 ターンで照合しきれないときに分ける）のうち、整理係の担当を分けない点を改め、日次の夜にも分割のターンを設ける。
- Supersedes（一部）: [ADR-0045 夜のプロンプトは目的を伝え、印の付いたモデルだけに手順を足す](0045-tell-nightly-roles-their-goals-and-add-guidance-by-model.md) の Decision 項 1（夜の各係に共通の事実と目的を渡す）に、目次の手本と片付け、分割の指針を加える。
- Supersedes（一部）: [ADR-0049 配置ごとの目的に沿って記憶を知識ベースに育てる](0049-grow-memory-around-an-instance-purpose.md) の Decision 項 2（知識の目的は `/memory/PURPOSE.md` に置く）の 4 ファイルとは別に、一番上の目次を本体に渡す。
- Supersedes（一部）: [ADR-0050 夜は記憶の見取り図を渡し、棚卸しで中身と構成を分けて見直す](0050-organize-memory-with-a-map-and-a-weekly-review.md) の Decision 項 2（毎晩、全体の見取り図と毎回読む層の目安を渡す）に目次の状態と見直した日を加え、項 3（週の棚卸しだけ、整理係を 2 ターンにする）のターン構成と本文の選び方を変える。
- Supersedes（一部）: [ADR-0059 トピックには今わかっていることを残し、棚卸しの同順位では大きいものを先に読む](0059-keep-topics-current-and-review-large-topics-first.md) の Decision 項 2（棚卸しの同順位では大きいトピックを先に読む）の割り当てをやめる。項 1（今の知識と日ごとの経緯を分ける）は保つ。
- Supersedes（一部）: [ADR-0117 日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md) の Decision 項 1（本体の共通ベースをターンの流れに沿って組み直す）の自動展開に一番上の目次を加える。
- Related: [ADR-0006 記憶は `/memory` の形を保ち、検査をやめ、コミットだけを sandbox の外で行う](0006-memory-kept-compatible-without-checks-committed-outside.md)。
- Related: [ADR-0051 照合と整理の基準は別々に持ち、成功したときだけ進める](0051-carry-unfinished-night-work-forward.md)。
- Related: [ADR-0052 夜の係が移動した記憶への参照は runner が直す](0052-repair-memory-references-after-nightly-moves.md)。
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)。
- Related: [ADR-0154 夜に日記を要約し、最近の出来事と習慣を本体のセッションに引き継ぐ](0154-carry-recent-events-and-routines-into-the-main-session.md)。

## References

- [本体と整理係のプロンプト](../../packages/runner/src/prompts.ts) の `systemPrompt`・`curatorSystemPrompt`・`reviewStructureInput`、[見取り図](../../packages/runner/src/memory-map.ts) の `memoryMap`（2027-01-02 確認）。
- [夜の切り替え](../../packages/runner/src/night.ts) の `Night.run`・`reviewStage`、[棚卸し](../../packages/runner/src/memory-review.ts) の `reviewTopics`・`planArchive`、[参照の修正](../../packages/runner/src/memory-moves.ts) の `repairMemoryReferences`（2027-01-02 確認）。
- [夜の道具](../../packages/runner/src/night-tools.ts) の `fileTools`、[要約の道具](../../packages/runner/src/summary-tools.ts) の `summaryTools`、[活動の送信](../../packages/runner/src/activities.ts) の `TurnRecorder.handle`、[Dockerfile](../../Dockerfile) の `sandbox-base` に含む ripgrep（2027-01-02 確認）。
- [sandbox 向けの口「目次と毎晩の整理」](../sandbox-api.md#目次と毎晩の整理)、[backend「夜の切り替え」](../backend.md#夜の切り替え)、[Kubernetes の配置の見本](../../deploy/kubernetes/README.md)（2027-01-02 確認）。
- [How Claude remembers your project](https://code.claude.com/docs/en/memory#auto-memory) の Auto memory。開始時に読む 1 件 1 行の目次と、別に置く本文の例（2027-01-02 確認）。
- [The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory) の Dreaming can build new memory representations。リンクで結んだページと検索を併用した実験（2027-01-02 確認）。
- [Make the auto-memory MEMORY.md index size limit configurable](https://github.com/anthropics/claude-code/issues/79217) の利用者による報告。下の目次がほとんど開かれなかったという一例であり、このシステムの測定ではない（2027-01-02 確認）。
