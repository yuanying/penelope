# 0143. GitHub では指定したリポジトリの PR への push を出来事にする

- Date: 2026-12-25
- Status: Accepted

## Context

エージェントがレビューで変更を求めた後、作者が修正を push しても、次の見回りまで気づけない。承認した後なら、push で承認が取り消されたことをレビューの取り消しとして受け取れる。変更を求めたときは取り消す承認がない。改めてレビューを頼まれなければ、依頼も取り消しも届かない。

GitHub は PR の head が更新されると `pull_request` の `synchronize` を送る。この配送だけでは、以前にレビューを頼まれた PR かどうかは分からない。一方、PR の取り込み先（base）のリポジトリと、push したアカウントは分かる。

## Decision

- `github` プラグインで、指定したリポジトリを base とする PR の `synchronize` を出来事にする。レビューの依頼・取り消しや作者への反応とは独立に有効にできる。リポジトリの指定がなければ push は通さない。
- 自分の push でターンを起こさないよう、push したアカウントが自分の PR への反応を受け取る作者の一覧にあれば除く。PR の作者やレビューの有無は問わない。頼まれた PR を覚えず、GitHub にも問い合わせない。
- レビューの依頼と同じく `batch` で渡す。どの更新かを見分けられるよう、PR の情報に変更前後の head の SHA と push したアカウントを添える。差分、本文、ブランチ名は載せない。
- 出来事の入口を守るため、署名の合う配送だけを読み、必要な欄が欠けたり形が違ったりすれば断る。設定が不正なら起動しない。

### 本 ADR で決定しないこと

- 設定の形式、照合の順序と出来事の欄（委譲先: References の「receivers の仕様」の「GitHub のプラグイン」）。

## Consequences

- レビューを頼み直さなくても、エージェントは定期の見回りを待たずに修正を知ることができる。代わりに、レビューしていない PR の push も届く。承認が取り消されると、同じ更新について push と取り消しの両方が届くこともある。
- 受け損ねた push は、これまでどおりエージェントが定期の見回りで拾う。

## Alternatives Considered

- **レビューを頼まれた PR の push だけを通す**: 依頼を覚えておく必要がある。取り込み先で絞れば、receivers は状態を持たずに済む。

## Related ADRs

- Supersedes（一部）: [ADR-0024 GitHub の webhook は状態を持たずに受け、レビューの依頼と取り消しの 2 つだけを出来事にする](0024-github-webhooks-pass-review-requests-and-dismissals-without-state.md) の Decision 項 3（CI の結果・push・閉じたことは通さず、エージェントが GitHub で見る）のうち、指定したリポジトリの PR への push を通さない点。
- Supersedes（一部）: [ADR-0124 GitHub では設定した作者の PR に届いた反応も出来事にする](0124-deliver-feedback-on-authored-pull-requests.md) の Decision 項 1（作者の一覧で、PR への反応を別に有効にする）のうち、同じ範囲の push を通さない点。作者への反応の扱いは変えない。

## References

以下は 2026-12-25 に確認。

- [GitHub Docs: Available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-a-pull-request-before-merging) の「Require a pull request before merging」（変更要求と古い承認の取り消し）。
- [GitHub の REST API スキーマ](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.json) の `webhook-pull-request-synchronize`（base、送り手、変更前後の SHA）。
- [receivers の仕様「GitHub のプラグイン」](../receivers.md#github-のプラグイン)（受信条件、出来事の形、push による承認の取り消しの配送記録）。
