# 0140. 住人に渡す文書の長さを CI で、削ってよい文と落ちた決まりを手元で確かめる

- Date: 2026-12-24
- Status: Accepted

## Context

住人（Pod で動くエージェント）には、システムプロンプトと GitHub の skill の両方で、Sentinel がサロゲートを本物の鍵に差し替えることを説明している。一方、A2A の skill には、送信後に記録が失敗しても再送せず結果を待つという、短さだけでは要否を判断できない決まりがある。

## Decision

ADR-0008 の Decision 項 1（事実と環境を伝え、やり方はエージェントに任せる）の考え方を skill とコネクタの文書にも広げる。文を消しても住人の行動が間違わなければ消す。誤操作を防ぐ手順や止まる条件は残す。

- 各リポジトリの CI は、文書ごとの文字数の上限がないか、超えていれば失敗させる。重複は、読む住人が違う場合もあるので知らせるだけにする。
- 書いたモデルとは別のモデルに手元で変更前後と関連文書を読ませ、消せる文、重複、落ちた決まりを挙げさせる。GitHub Actions で動かすと各リポジトリでモデルの鍵と利用費を用意する必要があるため、そこでは動かさない。
- 送信の許可がない資料は渡さず、公開リポジトリの検査に非公開の文書を混ぜない。失敗は未確認とする。結果は人が確かめてから PR に残す。

### 本 ADR で決定しないこと

- 個々の上限と検査の手順（委譲先: 各リポジトリの文書の上限一覧と、住人に渡す文書の基準）

## Consequences

文書を長くするときは上限の変更が差分に出る。文字数では分からない判断の変化も検討できる一方、手元の検査を忘れても CI は止められず、モデルの誤読を人が見分ける手間もかかる。

## Related ADRs

- Related: [ADR-0008 プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md)
- Related: [ADR-0020 コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す](0020-connectors-with-a-usage-document-listed-in-the-prompt.md)
- Related: [ADR-0035 道具の使い方とどの配置にも同じ skill は sandbox の image に skill として入れ、オーナー・記憶の後に並べる](0035-tool-usage-and-shared-skills-as-image-skills.md)

## References

- [runner の SENTINEL](../../packages/runner/src/prompts.ts) と [GitHub](../../packages/runner/image/skills/github/SKILL.md)（2026-12-24 確認）
- [Asking other agents (A2A)](../../packages/runner/image/skills/a2a/SKILL.md) の `Request file`（2026-12-24 確認）
- [住人に渡す skill とコネクタの文書](../resident-docs.md) と [このリポジトリの上限一覧](../../resident-docs.json)（2026-12-24 確認）
