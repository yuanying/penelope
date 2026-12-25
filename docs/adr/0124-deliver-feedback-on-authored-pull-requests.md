# 0124. GitHub では設定した作者の PR に届いた反応も出来事にする

- Date: 2026-12-12
- Status: Accepted（一部を [ADR-0143](0143-deliver-pushes-to-pull-requests-in-selected-repositories.md) で置き換え）

## Context

オーナーとエージェントが記事を共同で書く。エージェントが PR を出し、オーナーが GitHub のレビューやコメントで添削する。現行の `github` プラグインはレビューの依頼と取り消ししか知らせない。オーナーが PR 上で指摘しても、エージェントは別の知らせを受けるか、自分で GitHub を見に行くまで気づかない。

作者と操作したアカウントは、受けた配送から読める。会話のコメントは通常の issue と同じイベントで届くが、対象が PR かどうかを示す欄がある。クローズの配送は、マージされたかどうかも示す。過去の配送を覚えなくても、設定した作者の PR に対する操作かを決められる。

## Decision

### 1. 作者の一覧で、PR への反応を別に有効にする

- 設定したログインが作者である PR について、レビューの提出（承認・変更の依頼・コメント）、差分へのコメント、PR の会話へのコメント、マージと未マージのクローズを出来事にする。通常の issue、コメントの編集・削除、CI の結果、push は通さない。
- 作者として受け取るための一覧を、レビューを依頼される側の設定とは別に、同じ有効化に置く。自分の PR への反応だけも、従来のレビュー依頼・取り消しだけも受けられる。少なくとも一方の設定が必要である。既存の設定に作者としての受信は加わらず、レビュー依頼・取り消しの絞り方と出来事の形も変えない。
- PR の作者本人がした操作は通さない。自分の返信で再びターンが起きるのを避けるためである。レビューとコメントは GitHub が `User` と示す相手の操作だけを通し、bot の定型通知ではターンを起こさない。マージ・クローズは PR の結果なので、作者以外が行えば bot の操作でも通す。
- 送り手では、従来の Pull request と Pull request review に加え、作者として受け取る場合だけ Pull request review comment と Issue comment を購読する。後者には通常の issue へのコメントも届くが、プラグインはそれを通さない。

### 2. 作者の PR への反応は、起きていればすぐ渡す

- 作者の PR への反応は `now` にする。添削の往復を一括配送の待ち時間で止めず、マージ・クローズも同じ会話の区切りとして知らせる。起きていればターンを始めるか進行中のターンへ差し込む。眠りは終わらせない。従来のレビュー依頼と取り消しは `batch` のままとする。
- `stream` は従来と同じくリポジトリごととする。同じリポジトリの PR の出来事を同じ場所で読めるようにする。PR の番号と URL、操作したアカウント、レビューの状態、コメントやレビューへの URL、差分コメントのファイルと配送にある行、マージの有無を、種類に応じて中身に載せる。
- レビュー・コメントの本文は、短い指摘なら保存した出来事だけで読めるよう、上限を設けて中身に載せる。超えたときは切り詰めたことを示し、全文は GitHub で読めるようにする。PR の本文、差分、添付は写さない。本文を要約に埋めたり、専用の返事の口を付けたりしない。

### 3. 署名の合う 1 回の配送だけを使う

- 守る対象は、エージェントの出来事の入口と、そこから保存・配送される中身である。署名を先に確かめ、設定した範囲の操作だけを通す。作者としての設定がなければその種類の出来事は作らず、秘密や設定が不正なら起動しない。署名や必要な欄の形が合わなければ拒み、作者や操作を絞り込めないものは通さない。
- レビューとコメントは、GitHub がその書き手とリポジトリとの関係を `OWNER`・`MEMBER`・`COLLABORATOR` のいずれかと示すときだけ通す。公開リポジトリで、関係のない利用者からの投稿がターンを始めたり割り込んだりするのを防ぐためである。関係が確認できない、または知らない値なら通さない。一覧を変える設定は設けない。マージ・クローズにはこの絞り込みを加えない。
- 書き手とリポジトリとの関係は、通知を絞る目安であり、個別の書き込み権限を確かめるものではない。本文や題、リンクはオーナーの指示や新しい権限として扱わない。
- 1 回の配送から作る出来事は 0 件か 1 件とする。プラグインに状態、GitHub API への問い合わせ、再試行の待ち行列を足さない。取り込み口が受けてから成功を返し、同じ配送の送り直しは従来どおり backend が重複として落とす。

### 本 ADR で決定しないこと

- 設定名と検査の順番、本文の上限と欄の形（委譲先: References の「receivers の仕様書」）。
- ターンに中身をそのまま載せるかどうか（委譲先: References の「出来事の仕様書」に従う backend の受信元ごとの設定）。

## Consequences

- オーナーは GitHub に添削を書くだけで、起きているエージェントに知らせられる。1 回のレビューで提出と複数の差分コメントが別々に届くことがある。編集の単位にまとめるより、先に届いた指摘を待たせないことを選ぶ。
- 許した 3 種類の関係に当たらない利用者からの添削は、過去に寄稿した人のものも含め、自動では知らせない。その指摘を読むには GitHub で確認する必要がある。
- GitHub App で会話のコメントを受けるには Issues の読み取り権限も要る。設定した作者や対象から外れた配送は保存しない。採用したコメントの写しは保存期間中 `/sources` に残るので、GitHub で編集・削除しても保存済みの出来事は変わらない。
- GitHub は失敗した配送を自動では送り直さない。届かなかった指摘をプラグインで取り直すことはせず、送り直しや GitHub 上での確認に任せる。

## Alternatives Considered

- **レビュー依頼の作者一覧を流用する**: 依存の更新をレビューするために登録した bot の PR でも、無関係な反応が届く。作者としての関心は別に設定する。
- **新しいプラグインや webhook の有効化に分ける**: 同じ送り手から受けるために URL と秘密をもう一組持つことになる。受けたい種類は、同じ有効化の独立した設定で分けられる。
- **コメントできる `User` の投稿をすべて通す、または通す関係を設定で広げられるようにする**: 公開リポジトリでは、リポジトリと関係のない利用者も投稿できる。添削を届けるために、そうした投稿でターンを始めたり割り込んだりできる必要はない。
- **反応も `batch` にする**: 進行中のターンを割り込まない反面、オーナーが返事を待っている間も添削が一括配送を待つ。作者を明示して受ける反応は `now` にする。

## Related ADRs

- Superseded by（一部）: [ADR-0143 GitHub では指定したリポジトリの PR への push を出来事にする](0143-deliver-pushes-to-pull-requests-in-selected-repositories.md)（Decision 項 1（作者の一覧で、PR への反応を別に有効にする）のうち、指定したリポジトリの PR への push を通さない点）。
- Supersedes（一部）: [ADR-0024 GitHub の webhook は状態を持たずに受け、レビューの依頼と取り消しの 2 つだけを出来事にする](0024-github-webhooks-pass-review-requests-and-dismissals-without-state.md)（Decision 項 2（通す出来事は、レビューの依頼と、レビューの取り消しの 2 つだけ）と Decision 項 3（CI の結果・push・閉じたことは通さず、エージェントが GitHub で見る）の対象を広げる。Decision 項 4（封筒）と「守る対象と、失敗したときの倒し方」の、受ける設定と中身を従来の 2 種類だけに限る点も置き換える。既存の 2 種類の挙動と、署名の確かめ・状態を持たないことは変えない）
- Related: [ADR-0013 出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md)（配送の指定と中身の保管）。
- Related: [ADR-0069 エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md)（寝つく間・眠りの間の配送）。

## References

以下は 2026-12-12 に確認。

- [GitHub Docs: Webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads) の `pull_request`、`pull_request_review`、`pull_request_review_comment`、`issue_comment` の各節（action、マージの有無、購読と App の権限）。
- [GitHub の REST API スキーマ](https://github.com/github/rest-api-description/blob/main/descriptions/api.github.com/api.github.com.json) の `webhook-issue-comment-created`、`webhook-pull-request-review-comment-created` と `webhooks_review`（対象、作者、行、本文の欄。書き手とリポジトリとの関係はレビューでは `review.author_association`、両方のコメントでは `comment.author_association`）。
- [GitHub Docs: CommentAuthorAssociation](https://docs.github.com/en/graphql/reference/issues#commentauthorassociation)（`OWNER`・`MEMBER`・`COLLABORATOR`・`CONTRIBUTOR`・`FIRST_TIMER`・`FIRST_TIME_CONTRIBUTOR`・`MANNEQUIN`・`NONE` の意味）。
- [GitHub Docs: REST API endpoints for issues](https://docs.github.com/en/rest/issues/issues)（PR にも issue として扱う形があり、`pull_request` の欄で見分けられる）。
- [GitHub Docs: Handling failed webhook deliveries](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/handling-failed-webhook-deliveries)（失敗時の送り直し）。
- [`packages/receivers/src/plugins/github.ts` の `github`](../../packages/receivers/src/plugins/github.ts)（従来の絞り方と署名の確かめ）。
- [receivers の仕様書の「GitHub のプラグイン」](../receivers.md#github-のプラグイン)（設定、応答、封筒の中身）。
- [出来事の仕様書の「配送の指定」](../events.md#配送の指定)と「いつ渡すか」（`now`・`batch` の意味と眠りの扱い）。
