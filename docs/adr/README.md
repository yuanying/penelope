# ADR

penelope の設計の判断の記録です。1 つの ADR に 1 つの判断を書きます。

Status の「未実装」は、Accepted の決定、またはその項のうち、コードにまだ無いものを示します。実装する PR で、ADR の `- Status:` とこの表から一緒に外します。`make adr-ledger` は、両方が同じかを確かめます。

| 番号 | タイトル | Status |
| --- | --- | --- |
| 0001 | [1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md) | Accepted |
| 0002 | [出来事は取り込み口 1 つの待ち行列に入れ、sandbox の runner が取りにいく](0002-one-intake-and-a-runner-that-pulls-events.md) | Accepted（一部を ADR-0014 と [ADR-0078](0078-route-replies-through-the-house.md) で置き換え） |
| 0003 | [sandbox の外向きはすべて Sentinel を通し、既定は素通しで記録する](0003-all-egress-through-the-sentinel-passthrough-by-default.md) | Accepted（一部を ADR-0014 で置き換え） |
| 0004 | [本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md) | Accepted（一部を ADR-0021 と [ADR-0138](0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md) で置き換え） |
| 0005 | [承認待ちは Sentinel が持ち、オーナーは Web UI で答える](0005-approvals-held-by-the-sentinel-answered-in-the-web-ui.md) | Accepted（未実装。一部を [ADR-0079](0079-open-resident-pages-from-the-house.md) で置き換え） |
| 0006 | [記憶は `/memory` の形を保ち、検査をやめ、コミットだけを sandbox の外で行う](0006-memory-kept-compatible-without-checks-committed-outside.md) | Accepted（一部を ADR-0049・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md) で置き換え。ADR-0058 で保守を追加） |
| 0007 | [セッションは 1 本にし、夜に振り返り・整理係・新しいセッションの 3 段で切り替える](0007-one-session-switched-nightly-with-a-one-turn-curator.md) | Accepted（一部を ADR-0044 と [ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md) で置き換え） |
| 0008 | [プロンプトは事実と環境だけを伝え、やり方は任せる](0008-prompts-state-facts-and-leave-the-how.md) | Accepted（一部を ADR-0045・ADR-0049・[ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md)・[ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)・[ADR-0129](0129-keep-todays-findings-in-turn-text.md)・[ADR-0160](0160-keep-who-did-or-said-what-in-memory.md) で置き換え） |
| 0009 | [最初の UI は Web だけにし、新しい API と Astryx で作る](0009-web-ui-first-with-a-new-api-and-astryx.md) | Accepted（一部を ADR-0016 で置き換え。一部を [ADR-0079](0079-open-resident-pages-from-the-house.md) で置き換え） |
| 0010 | [人は GitHub OAuth で、A2A の送り手は ServiceAccount の token で確かめる](0010-github-oauth-for-people-tokenreview-for-a2a.md) | Accepted（一部を ADR-0018 で置き換え） |
| 0011 | [sandbox の image は開発の一式を持ち、汎用のユーザーの HOME で作業する](0011-a-full-dev-image-and-a-generic-user-home.md) | Accepted |
| 0012 | [なつみベースのペネロペからは、並べて立ち上げてから切り替え、戻せる形を保つ](0012-move-penelope-side-by-side-and-keep-a-way-back.md) | Accepted |
| 0013 | [出来事の中身は backend が `/sources` に追記し、ターンには要約と場所だけを渡す](0013-event-contents-in-sources-and-summaries-in-turns.md) | Accepted（一部を [ADR-0055](0055-show-unfinished-work-in-heartbeats.md) と [ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md)・[ADR-0104](0104-carry-events-with-other-turn-input.md)・[ADR-0157](0157-choose-both-batch-waits-once-per-batch.md) で置き換え） |
| 0014 | [sandbox の loopback は sandbox に任せ、Pod の中の口は Unix socket だけで待ち受ける](0014-sandbox-loopback-left-open-and-pod-ports-on-unix-sockets.md) | Accepted |
| 0015 | [終わったターンは、モデルに送る直前に機械的に畳み、セッションの記録は書き換えない](0015-fold-ended-turns-before-they-are-sent.md) | Accepted（一部を ADR-0031 と [ADR-0071](0071-skip-the-fold-request-after-turns-without-tools.md)、[ADR-0077](0077-keep-folded-tool-calls-as-tool-messages.md)、[ADR-0129](0129-keep-todays-findings-in-turn-text.md)、[ADR-0135](0135-keep-skill-and-memory-reads-in-folded-turns.md) で置き換え） |
| 0016 | [最初の Web UI からアバターを表情ごとの絵で出し、アバターは 1 つの部品に閉じる](0016-show-the-avatar-and-expression-from-the-first-web-ui.md) | Accepted（一部を [ADR-0078](0078-route-replies-through-the-house.md) で置き換え） |
| 0017 | [ターンの入力は 1 行 1 件の JSON を `<events>` で囲み、1 件の型を契約にする](0017-turn-input-as-json-lines-in-events.md) | Accepted |
| 0018 | [A2A の依頼は backend が Task として持って出来事にし、送り手は差し替えられる確かめ方で確かめる](0018-a2a-tasks-in-the-backend-and-replaceable-sender-checks.md) | Accepted（一部を ADR-0047 で置き換え） |
| 0019 | [ssh は別のコンテナの ssh-agent の socket で行い、鍵は sandbox に見せない](0019-ssh-through-an-agent-socket-keys-kept-out-of-the-sandbox.md) | Superseded by ADR-0021 |
| 0020 | [コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す](0020-connectors-with-a-usage-document-listed-in-the-prompt.md) | Accepted（一部を ADR-0035 で置き換え） |
| 0021 | [自分で作った VM への ssh の鍵は、エージェントが自分で HOME に作る](0021-her-own-ssh-key-in-home-for-the-vms-she-makes.md) | Accepted |
| 0022 | [サブエージェントは runner が非同期に回し、本体とだけツールと自分宛ての出来事でやりとりする](0022-sub-agents-run-by-the-runner-and-talk-only-to-the-main-agent.md) | Accepted（一部を [ADR-0055](0055-show-unfinished-work-in-heartbeats.md)・[ADR-0149](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md) で置き換え） |
| 0023 | [receivers のプラグインはリポジトリの中に持って配置の設定で有効にし、最初に Alertmanager の webhook を受ける](0023-receivers-plugins-in-the-repository-and-alertmanager-first.md) | Accepted |
| 0024 | [GitHub の webhook は状態を持たずに受け、レビューの依頼と取り消しの 2 つだけを出来事にする](0024-github-webhooks-pass-review-requests-and-dismissals-without-state.md) | Accepted（一部を [ADR-0124](0124-deliver-feedback-on-authored-pull-requests.md) と [ADR-0143](0143-deliver-pushes-to-pull-requests-in-selected-repositories.md) で置き換え） |
| 0025 | [Sentinel のホストの登録に、左端の 1 ラベルだけのワイルドカードを書ける](0025-wildcard-host-registrations-for-one-left-most-label.md) | Accepted（一部を [ADR-0054](0054-share-surrogates-only-for-the-same-key-source.md) で置き換え） |
| 0026 | [なつみ・ミャオ・アキも 1 人 1 つの配置で penelope に移し、記憶は履歴ごと写して、戻し道は持たない](0026-move-natsumi-myao-and-aki-one-deployment-each-without-a-way-back.md) | Accepted（一部を [ADR-0043](0043-the-owner-picks-the-model-and-thinking-level-in-the-web-ui.md) で置き換え） |
| 0027 | [本人への返事はすべて Web Push で知らせ、購読は配置ごとに backend が持つ](0027-every-reply-sent-by-web-push-with-subscriptions-per-deployment.md) | Superseded by [ADR-0079](0079-open-resident-pages-from-the-house.md) |
| 0028 | [Slack は receivers のプラグインが Socket Mode で受け、つなぎ直しのたびに最近の発言を取り直す](0028-slack-received-over-socket-mode-by-a-receivers-plugin.md) | Accepted |
| 0029 | [Slack の出来事はターンに inline で載せ、前のターンからの変化をチャンネルとスレッドの形で描く](0029-slack-events-inline-drawn-as-channels-and-threads.md) | Accepted |
| 0030 | [裏の仕事は runner が道具で起こし、終わったら出力の末尾を持つ出来事を本体に入れる](0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md) | Accepted |
| 0031 | [起きている時間に何もない時間が続いたら、backend が heartbeat の出来事を入れる](0031-a-heartbeat-event-after-quiet-minutes-in-awake-hours.md) | Accepted（一部を [ADR-0055](0055-show-unfinished-work-in-heartbeats.md)・[ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md)・[ADR-0071](0071-skip-the-fold-request-after-turns-without-tools.md) で置き換え） |
| 0032 | [返事に sandbox の画像を添え、backend が写して Web UI で見せる](0032-images-attached-to-a-reply-copied-by-the-backend.md) | Accepted（一部を [ADR-0078](0078-route-replies-through-the-house.md) で置き換え） |
| 0033 | [Slack への投稿は読み取りの CLI に足し、鍵はサロゲートのまま Sentinel を通す](0033-slack-posts-through-slackctl-with-the-token-stand-in.md) | Accepted |
| 0034 | [オーナーが送った画像も backend が写し、会話の履歴の行に結び付ける](0034-images-the-owner-sends-copied-by-the-backend.md) | Superseded by [ADR-0078](0078-route-replies-through-the-house.md) and [ADR-0079](0079-open-resident-pages-from-the-house.md) |
| 0035 | [道具の使い方とどの配置にも同じ skill は sandbox の image に skill として入れ、オーナー・記憶の後に並べる](0035-tool-usage-and-shared-skills-as-image-skills.md) | Accepted（一部を ADR-0042 で置き換え） |
| 0036 | [アバターは記憶の中で育て、最初の 1 回だけ backend が選んだアバターを写す](0036-the-avatar-grown-in-memory-copied-once-by-the-backend.md) | Accepted（一部を [ADR-0092](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md) と [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) で置き換え） |
| 0037 | [main への push ごとに image を `main` の tag で出し、脆弱性対応の係の PR がマージされたらすぐにパッチ版を出す](0037-a-main-image-to-scan-and-a-vulnerability-fix-released-at-once.md) | Accepted（一部を [ADR-0158](0158-pin-the-sandbox-base-by-index-digest.md) で置き換え） |
| 0038 | [活動の記録は backend が 1 行の要約として持ち、ターンの結果と夜の段の結果を runner が知らせる](0038-the-activity-record-kept-as-one-line-summaries-by-the-backend.md) | Accepted（一部を ADR-0044 と [ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md)・[ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)・[ADR-0148](0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md)・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md) で置き換え） |
| 0039 | [Pi 拡張はオーナーの置き場と記憶から本人のセッションだけに読み込む](0039-load-owner-and-memory-extensions-in-the-main-session.md) | Accepted（一部を [ADR-0110](0110-load-owner-extensions-in-sub-agent-sessions.md) で置き換え） |
| 0040 | [Signal は receivers のプラグインが signal-cli の JSON-RPC で受け、送り口は Sentinel から Unix socket で届ける](0040-signal-through-signal-cli-in-a-receivers-plugin-with-a-send-socket.md) | Accepted |
| 0042 | [配置が一覧に載せる image の skill を選ぶ](0042-select-image-skills-per-deployment.md) | Accepted |
| 0043 | [モデルと思考の深さはオーナーが設定画面で選ぶ](0043-the-owner-picks-the-model-and-thinking-level-in-the-web-ui.md) | Accepted（一部を ADR-0044・[ADR-0125](0125-load-claude-bridge-from-the-deployment.md)・[ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)・[ADR-0149](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md) で置き換え） |
| 0044 | [夜は記憶を原本と照合してから整理し、週に一度は棚卸しする](0044-check-memory-against-records-before-nightly-organization.md) | Accepted（一部を ADR-0050・ADR-0051・[ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md) と [ADR-0125](0125-load-claude-bridge-from-the-deployment.md)・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0045 | [夜のプロンプトは目的を伝え、印の付いたモデルだけに手順を足す](0045-tell-nightly-roles-their-goals-and-add-guidance-by-model.md) | Accepted（項 2 は未実装。一部を [ADR-0059](0059-keep-topics-current-and-review-large-topics-first.md)・[ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)・[ADR-0153](0153-stop-tool-loops-for-marked-models.md)・[ADR-0160](0160-keep-who-did-or-said-what-in-memory.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0046 | [モデル要求では接続先の上限に合わせて古い画像を省き、失敗を次のターンに伝える](0046-budget-images-before-model-requests.md) | Accepted |
| 0047 | [A2A のメッセージで画像を受け、Task の成果として返す](0047-exchange-images-over-a2a.md) | Accepted |
| 0048 | [A2A は `ask-agent` で名前を指定して頼み、裏の仕事で返事を待つ](0048-ask-agents-by-name-and-wait-in-a-background-job.md) | Accepted（一部を [ADR-0081](0081-save-ask-agent-requests-with-replies.md) で置き換え） |
| 0049 | [配置ごとの目的に沿って記憶を知識ベースに育てる](0049-grow-memory-around-an-instance-purpose.md) | Accepted（一部を [ADR-0117](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md)・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md)・[ADR-0160](0160-keep-who-did-or-said-what-in-memory.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0050 | [夜は記憶の見取り図を渡し、棚卸しで中身と構成を分けて見直す](0050-organize-memory-with-a-map-and-a-weekly-review.md) | Accepted（一部を ADR-0059・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0051 | [照合と整理の基準は別々に持ち、成功したときだけ進める](0051-carry-unfinished-night-work-forward.md) | Accepted |
| 0052 | [夜の係が移動した記憶への参照は runner が直す](0052-repair-memory-references-after-nightly-moves.md) | Accepted（一部を [ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md) で置き換え） |
| 0053 | [目的に沿った問いで記憶を評価する CLI を持つ](0053-evaluate-memory-with-purpose-questions.md) | Accepted |
| 0054 | [同じ出どころの鍵に限り、複数の登録でサロゲートを共有できる](0054-share-surrogates-only-for-the-same-key-source.md) | Accepted |
| 0055 | [残っている仕事は heartbeat の出来事にだけ載せる](0055-show-unfinished-work-in-heartbeats.md) | Accepted（一部を [ADR-0069](0069-sleep-by-her-own-call-until-a-wake-time.md) で置き換え） |
| 0056 | [記憶の画面はコミット済みの版を読み、活動の記録と行き来できるようにする](0056-read-committed-memory.md) | Accepted（一部を ADR-0057・ADR-0058 で置き換え） |
| 0057 | [オーナーによる記憶の編集と復元は、backend が 1 ファイルずつ確定する](0057-edit-existing-memory-in-the-backend.md) | Accepted |
| 0058 | [記憶の差分統計は必要な変更だけを計算し、Git の保守は backend が行う](0058-read-memory-history-on-demand.md) | Accepted |
| 0059 | [トピックには今わかっていることを残し、棚卸しの同順位では大きいものを先に読む](0059-keep-topics-current-and-review-large-topics-first.md) | Accepted（一部を [ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0060 | [答える口は出来事が持ち、送信を試みなければ一度だけ知らせる](0060-answer-through-the-event-source.md) | Accepted（一部を [ADR-0078](0078-route-replies-through-the-house.md)・[ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) で置き換え） |
| 0061 | [ターンのコミット前に runner が記憶の共有権限をそろえる](0061-share-memory-worktree-access-before-turn-commits.md) | Accepted |
| 0062 | [本体とサブエージェントに Pi の codemode を加える](0062-add-codemode-to-main-and-sub-agent-sessions.md) | Accepted（一部を [ADR-0110](0110-load-owner-extensions-in-sub-agent-sessions.md) で置き換え） |
| 0063 | [複数の配置をまとめる iPhone アプリを、一本の Passive View の木で作る](0063-native-iphone-app-with-a-passive-view-tree.md) | Accepted（一部を [ADR-0080](0080-connect-the-iphone-app-to-the-house.md) で置き換え） |
| 0064 | [iPhone の Bearer token は配置の backend が端末ごとに発行する](0064-backend-issued-bearer-tokens-for-iphone.md) | Superseded by [ADR-0080](0080-connect-the-iphone-app-to-the-house.md) |
| 0065 | [iPhone へは各 backend が本文を暗号化して APNs で知らせる](0065-encrypted-reply-notifications-over-apns.md) | Superseded by [ADR-0080](0080-connect-the-iphone-app-to-the-house.md) |
| 0066 | [一覧は配置ごとの要約の流れを読み、未読は backend が持つ](0066-agent-summary-stream-and-shared-unread.md) | Superseded by [ADR-0080](0080-connect-the-iphone-app-to-the-house.md) |
| 0067 | [iPhone アプリは CI で署名し、TestFlight の内部テストだけに配る](0067-distribute-iphone-builds-through-internal-testflight.md) | Accepted（一部を [ADR-0080](0080-connect-the-iphone-app-to-the-house.md) で置き換え） |
| 0068 | [眠気は backend が 1 つの値にし、元の事実と並べてターンの始まりと heartbeat に渡す](0068-sleepiness-as-one-value-with-its-facts.md) | Accepted |
| 0069 | [エージェントは `sleep` で自分で眠り、起きる時刻まで出来事を受け取らない](0069-sleep-by-her-own-call-until-a-wake-time.md) | Accepted（一部を [ADR-0091](0091-let-the-owner-wake-a-sleeping-agent.md)・[ADR-0103](0103-deliver-reactions-to-the-speaking-agent.md)・[ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)・[ADR-0147](0147-drain-waiting-inputs-together-and-defer-them-on-sleep.md)・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md) で置き換え） |
| 0070 | [気分は `mood` で自分で決め、次に変えるまで続く](0070-a-mood-she-sets-that-lasts.md) | Accepted（一部を [ADR-0093](0093-add-a-face-to-the-mood.md) で置き換え） |
| 0071 | [ツールを呼ばず地の文も無く終わったターンには、畳む前の頼みを送らない](0071-skip-the-fold-request-after-turns-without-tools.md) | Accepted |
| 0072 | [backend は数だけの metrics を別の待ち受けに出し、backup は眠りが済んだ時刻と比べて始める](0072-number-only-metrics-and-backups-after-sleep.md) | Accepted（一部を [ADR-0150](0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) で置き換え） |
| 0073 | [receivers のプラグインは本体の status を読み、heartbeat に載せる様子を預けられる](0073-let-receiver-plugins-read-status-and-leave-heartbeat-notes.md) | Accepted（一部を [ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) で置き換え） |
| 0074 | [家は居場所と会話を持つ 1 つのサーバーにし、receivers のプラグインと CLI で差し込む](0074-a-house-server-plugged-in-through-receivers-and-a-cli.md) | Superseded by [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（それまでに一部を [ADR-0078](0078-route-replies-through-the-house.md)・[ADR-0088](0088-share-the-owners-location-while-away.md)・[ADR-0089](0089-let-agents-go-out-with-their-owner.md)・[ADR-0095](0095-keep-single-use-standing-pictures-in-the-house.md)・[ADR-0096](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md)・[ADR-0103](0103-deliver-reactions-to-the-speaking-agent.md)・[ADR-0106](0106-show-peoples-sleep-and-status-note.md)・[ADR-0107](0107-carry-the-latest-person-status-change.md)・[ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) で置き換え） |
| 0075 | [家では住人は多くても 1 つの部屋にいて、部屋の発言は同じ部屋の起きている住人のターンを始める](0075-rooms-where-speech-starts-turns-of-awake-residents.md) | Superseded by [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（それまでに一部を [ADR-0078](0078-route-replies-through-the-house.md)・[ADR-0079](0079-open-resident-pages-from-the-house.md)・[ADR-0082](0082-keep-people-in-rooms-until-they-leave.md)・[ADR-0087](0087-show-resident-profiles-with-owner-only-details.md)・[ADR-0088](0088-share-the-owners-location-while-away.md)・[ADR-0089](0089-let-agents-go-out-with-their-owner.md)・[ADR-0103](0103-deliver-reactions-to-the-speaking-agent.md)・[ADR-0106](0106-show-peoples-sleep-and-status-note.md) で置き換え） |
| 0076 | [人への配信は表示中の部屋で絞らず、入退室の応答で画面を移さない](0076-keep-house-stream-and-navigation-independent.md) | Accepted（一部を [ADR-0086](0086-issue-house-device-credentials-without-expiry.md) で置き換え） |
| 0077 | [畳んだターンのツール呼び出しを、呼び出しと結果の組で残す](0077-keep-folded-tool-calls-as-tool-messages.md) | Accepted（一部を [ADR-0135](0135-keep-skill-and-memory-reads-in-folded-turns.md) で置き換え） |
| 0078 | [`reply` は今いる部屋か、出かけているときはオーナーに届ける](0078-route-replies-through-the-house.md) | Superseded by [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（それまでに一部を [ADR-0087](0087-show-resident-profiles-with-owner-only-details.md)・[ADR-0088](0088-share-the-owners-location-while-away.md)・[ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md)・[ADR-0101](0101-attach-pdfs-to-speech-in-the-house.md) で置き換え） |
| 0079 | [会話する配置は家に住み、承認は家で答え、個人のページは家から開く](0079-open-resident-pages-from-the-house.md) | Accepted（項 3 の一部を [ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)、項 4 を [ADR-0133](0133-answer-resident-approvals-at-one-house-desk.md) で置き換え） |
| 0080 | [iPhone アプリは家に接続し、家から通知する](0080-connect-the-iphone-app-to-the-house.md) | Accepted（一部を [ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) で置き換え） |
| 0081 | [`ask-agent` は頼んだ本文を返事と同じ Task のディレクトリに残す](0081-save-ask-agent-requests-with-replies.md) | Accepted |
| 0082 | [人の居場所はブラウザの接続で変えない](0082-keep-people-in-rooms-until-they-leave.md) | Accepted（一部を [ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md) で置き換え） |
| 0083 | [ターンの途中経過は個人のページの活動の記録で流す](0083-stream-turn-activity-on-the-personal-page.md) | Accepted |
| 0084 | [家は住人がターンの途中かを見せ、ターンの中身は持たない](0084-show-resident-activity-without-turn-content.md) | Accepted（一部を [ADR-0087](0087-show-resident-profiles-with-owner-only-details.md) で置き換え） |
| 0085 | [家は未読を共有し、1 対 1 と本人宛ての発言を知らせる](0085-share-house-unread-and-notify-addressed-speech.md) | Accepted（一部を [ADR-0090](0090-route-companion-speech-to-an-outing-conversation.md)・[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) で置き換え） |
| 0086 | [家のアプリ用の資格は期限を付けず、端末ごとに失効させる](0086-issue-house-device-credentials-without-expiry.md) | Accepted |
| 0087 | [住人のプロフィールに最後の表情を出し、外出中の詳しい様子はオーナーだけに見せる](0087-show-resident-profiles-with-owner-only-details.md) | Superseded by [ADR-0115](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（それまでに一部を [ADR-0088](0088-share-the-owners-location-while-away.md)・[ADR-0089](0089-let-agents-go-out-with-their-owner.md)・[ADR-0106](0106-show-peoples-sleep-and-status-note.md) で置き換え） |
| 0088 | [出かけている本人の居場所を本人のエージェントに伝える](0088-share-the-owners-location-while-away.md) | Accepted |
| 0089 | [本人とエージェントが出かけているときは一緒にいられる](0089-let-agents-go-out-with-their-owner.md) | Accepted（一部を [ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md)・[ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md) で置き換え） |
| 0090 | [一緒に出かけている本人とエージェントは外出先の会話で話す](0090-route-companion-speech-to-an-outing-conversation.md) | Accepted（一部を [ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) で置き換え） |
| 0091 | [オーナーは記憶の整理を終えて眠っているエージェントを起こせる](0091-let-the-owner-wake-a-sleeping-agent.md) | Accepted（一部を [ADR-0108](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) で置き換え） |
| 0092 | [服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md) | Accepted（一部を [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md)・[ADR-0121](0121-let-the-owner-and-allowed-agents-add-outfits.md) と [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) で置き換え） |
| 0093 | [気分に表情を 1 つ添え、次に変えるまで続ける](0093-add-a-face-to-the-mood.md) | Accepted |
| 0094 | [ポーズの案は 1 つの一覧で育て、たんすとポーズの案を書くのは backend だけにする](0094-grow-poses-in-one-list-written-by-the-backend.md) | Accepted（一部を [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) と [ADR-0122](0122-edit-outfits-and-poses-in-place.md) で置き換え） |
| 0095 | [立ち絵は使い切りの在庫として家が持ち、そのエージェントのオーナーにだけ配る](0095-keep-single-use-standing-pictures-in-the-house.md) | Accepted（一部を [ADR-0098](0098-draw-one-time-stock-orders-after-replenishment.md) と [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) で置き換え） |
| 0096 | [立ち絵は sandbox の描き手がモデルを回さずに描き、在るべき在庫に近づける](0096-draw-standing-pictures-in-the-sandbox-without-the-model.md) | Accepted（一部を [ADR-0098](0098-draw-one-time-stock-orders-after-replenishment.md) で置き換え） |
| 0097 | [カメラは家から立ち絵を受け取り、撮った絵と捨てた絵を家に知らせる](0097-serve-the-camera-from-the-house.md) | Accepted |
| 0098 | [家は立ち絵の一回限りの注文を持ち、描き手は自動補充の後で描く](0098-draw-one-time-stock-orders-after-replenishment.md) | Accepted |
| 0099 | [家は全服・全ポーズの名前と見本の参照を status とは別に受け取る](0099-send-a-wardrobe-catalog-separately-from-status.md) | Accepted（一部を [ADR-0120](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) と [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) で置き換え） |
| 0100 | [オーナーは家で立ち絵の在庫を見て片付ける](0100-show-stock-to-the-owner-in-the-house.md) | Accepted |
| 0101 | [家の発言に PDF を添えられる](0101-attach-pdfs-to-speech-in-the-house.md) | Accepted |
| 0102 | [家のリアクションは発言に付け、会話の行を増やさない](0102-keep-reactions-on-house-speech.md) | Accepted（一部を [ADR-0105](0105-limit-room-reactions-to-present-people.md) で置き換え） |
| 0103 | [自分の発言に付いたリアクションだけをエージェントに届ける](0103-deliver-reactions-to-the-speaking-agent.md) | Accepted |
| 0104 | [他の出来事で始まるターンにだけ同乗する配送を加える](0104-carry-events-with-other-turn-input.md) | Accepted |
| 0105 | [人がリアクションを付け外しできるのは今いる部屋だけ](0105-limit-room-reactions-to-present-people.md) | Accepted |
| 0106 | [人の眠りと一言を家の住人全員に見せる](0106-show-peoples-sleep-and-status-note.md) | Accepted |
| 0107 | [人の status の変更は人ごとの最新 1 件を同乗で届ける](0107-carry-the-latest-person-status-change.md) | Accepted |
| 0108 | [家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md) | Accepted（一部を [ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md)・[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)・[ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)・[ADR-0141](0141-show-time-limited-access-requests-at-the-house-desk.md) で置き換え） |
| 0109 | [互換の分岐には消す版を書き、その版を出したら CI で落とす](0109-mark-compat-branches-with-the-version-to-remove-them.md) | Accepted |
| 0110 | [サブエージェントのセッションにもオーナーの拡張を読み込む](0110-load-owner-extensions-in-sub-agent-sessions.md) | Accepted |
| 0111 | [`ask-agent` は返事の URL のファイル部品を、頼んだ相手と同じオリジンからだけ取ってくる](0111-fetch-url-file-parts-from-the-asked-agents-origin.md) | Accepted |
| 0112 | [人とエージェントに見せる時刻は配置の時間帯で描き、保存と部品の間の時刻は変えない](0112-show-times-in-the-deployments-time-zone-and-keep-stored-times.md) | Accepted |
| 0113 | [意図した停止を家に知らせ、再起動中として見せる](0113-show-a-resident-restarting-after-a-deliberate-stop.md) | Accepted |
| 0114 | [家からエージェントへの届け待ちは種類を付けた 1 本の一覧で返し、家のプラグインは種類の表で受ける](0114-return-house-deliveries-as-one-list-with-kinds.md) | Accepted |
| 0115 | [家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md) | Accepted（一部を [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md)・[ADR-0132](0132-offer-house-mcp-tools-only-in-their-rooms.md)・[ADR-0134](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md)・[ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)・[ADR-0144](0144-let-residents-build-widgets-for-rooms-with-a2ui.md)・[ADR-0145](0145-let-agents-rewrite-the-description-of-their-current-room.md) で置き換え） |
| 0116 | [X 検索は sandbox の独立したコマンドにする](0116-keep-x-search-as-a-standalone-sandbox-command.md) | Accepted |
| 0117 | [日中のシステムプロンプトはターンの仕組みを伝え、印の付いたモデルだけを補強する](0117-explain-turns-and-guide-marked-models-in-the-daytime-prompt.md) | Accepted（一部を [ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md)・[ADR-0153](0153-stop-tool-loops-for-marked-models.md)・[ADR-0154](0154-carry-recent-events-and-routines-into-the-main-session.md)・[ADR-0161](0161-index-tidy-and-split-memory-at-night.md) で置き換え） |
| 0118 | [部屋の出入りと発言の結果で、その場にいた住人をエージェントに示す](0118-show-occupants-on-room-movements-and-replies.md) | Accepted |
| 0119 | [LiDAR のある iPhone の背面カメラでは、立ち絵を置いた距離で手前の物に隠し、全身の足元に接地影を落とす](0119-hide-camera-figures-behind-nearer-things-by-lidar-depth.md) | Accepted |
| 0120 | [たんすとポーズの案は記憶から出し、backend が SQLite と記憶の外の見本で持つ](0120-keep-the-wardrobe-and-poses-in-the-backend-out-of-memory.md) | Accepted |
| 0121 | [オーナーと許したほかの配置も、エージェントのたんすに服を足せる](0121-let-the-owner-and-allowed-agents-add-outfits.md) | Accepted（一部を [ADR-0123](0123-let-allowed-senders-read-the-wardrobe-before-giving.md) で置き換え） |
| 0122 | [服とポーズは ID を変えずに直せる](0122-edit-outfits-and-poses-in-place.md) | Accepted |
| 0123 | [服を贈ってよい送り手は、贈る前に相手のたんすの服の一覧を読める](0123-let-allowed-senders-read-the-wardrobe-before-giving.md) | Accepted（一部を [ADR-0131](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) で置き換え） |
| 0124 | [GitHub では設定した作者の PR に届いた反応も出来事にする](0124-deliver-feedback-on-authored-pull-requests.md) | Accepted（一部を [ADR-0143](0143-deliver-pushes-to-pull-requests-in-selected-repositories.md) で置き換え） |
| 0125 | [Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md) | Accepted（一部を [ADR-0149](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md)・[ADR-0151](0151-allow-deployments-to-patch-pi-claude-bridge.md)・[ADR-0152](0152-offer-the-two-newest-opus-and-sonnet-versions-and-keep-selections.md) で置き換え） |
| 0126 | [heartbeat の待ち時間に揺らぎを持たせ、何もない時間ごとに一度だけ決める](0126-choose-the-heartbeat-wait-once-per-quiet-period.md) | Accepted |
| 0127 | [配置が決めた秒数を Pi の `bash` の既定値と上限にする](0127-limit-bash-time-in-the-runner.md) | Accepted |
| 0128 | [カメラの立ち絵の色を背景に合わせ、手で決めた光の向きに影を落とす](0128-match-camera-figures-to-the-scene-and-cast-shadows.md) | Accepted |
| 0129 | [今日のうちにまた使う情報を地の文に残すよう、共通のプロンプトで例を挙げて伝える](0129-keep-todays-findings-in-turn-text.md) | Accepted（一部を [ADR-0135](0135-keep-skill-and-memory-reads-in-folded-turns.md) で置き換え） |
| 0130 | [配置が用意した MCP サーバーの道具を Pi の codemode 経由で渡す](0130-expose-deployment-mcp-servers-through-codemode.md) | Accepted |
| 0131 | [部屋と外出先で、相手のいまの様子はモデルへの要求にだけ添え、着替えは出来事として届ける](0131-show-current-company-only-in-model-requests-and-deliver-outfit-changes.md) | Accepted |
| 0132 | [家の MCP の道具は、置いた部屋にいるエージェントだけが使える](0132-offer-house-mcp-tools-only-in-their-rooms.md) | Accepted |
| 0133 | [住人の操作の承認は、オーナーが家の一つの窓口で答える](0133-answer-resident-approvals-at-one-house-desk.md) | Accepted（一部を [ADR-0138](0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md)・[ADR-0141](0141-show-time-limited-access-requests-at-the-house-desk.md) で置き換え） |
| 0134 | [オーナーとの DM は居場所によらず専用の道具で話し、エージェントは家を出入りでき、家を離れている間は止められる](0134-talk-in-dms-anywhere-move-agents-in-and-out-of-the-house-and-pause-agents-away.md) | Accepted（未実装。一部を [ADR-0139](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md)・[ADR-0156](0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md) で置き換え） |
| 0135 | [畳んだターンに skill と記憶の `read` の結果を残す](0135-keep-skill-and-memory-reads-in-folded-turns.md) | Accepted |
| 0136 | [住人を元のクラスタの外の Kubernetes に置き、身元は元のクラスタの ServiceAccount の token をファイルで渡す](0136-place-residents-outside-the-original-cluster-with-token-files-from-it.md) | Accepted（一部を [ADR-0137](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) で置き換え） |
| 0137 | [オーナーは backend のコンテナのコンソールから本体のセッションに直接話しかけ、ターンを書きかけから見る](0137-talk-to-the-main-session-from-a-console-in-the-backend-container.md) | Accepted |
| 0138 | [期限付きの許可は住人が backend に申請し、オーナーはコンソールで見て手元の道具で答える](0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md) | Accepted（Decision 項 3 の一部を [ADR-0141](0141-show-time-limited-access-requests-at-the-house-desk.md) で、項 4・5 の一部を [ADR-0142](0142-request-time-limited-kubectl-access-without-returning-the-token.md) で置き換え） |
| 0139 | [オーナーは自分のエージェントを部屋へ移し、寝かせられる](0139-let-the-owner-move-an-agent-to-a-room-and-put-the-agent-to-sleep.md) | Accepted |
| 0140 | [住人に渡す文書の長さを CI で、削ってよい文と落ちた決まりを手元で確かめる](0140-keep-resident-documents-concise.md) | Accepted |
| 0141 | [期限付きの許可の申請は家の窓口でも見せて知らせ、答えは手元の道具に限る](0141-show-time-limited-access-requests-at-the-house-desk.md) | Accepted |
| 0142 | [kubectl の期限付きの権限も住人が申請し、token は応答と別に Sentinel に渡す](0142-request-time-limited-kubectl-access-without-returning-the-token.md) | Accepted |
| 0143 | [GitHub では指定したリポジトリの PR への push を出来事にする](0143-deliver-pushes-to-pull-requests-in-selected-repositories.md) | Accepted |
| 0144 | [住人のエージェントは A2UI で Widget を組み、家の部屋に置ける](0144-let-residents-build-widgets-for-rooms-with-a2ui.md) | Accepted |
| 0145 | [住人のエージェントは今いる部屋の説明を書き換えられる](0145-let-agents-rewrite-the-description-of-their-current-room.md) | Accepted |
| 0146 | [Widget は作者が宣言した欄で人の入力を受け、画像は家に保存する](0146-accept-declared-widget-inputs-and-store-images-with-the-widget.md) | Accepted |
| 0147 | [溜まった割り込みはまとめて渡し、眠りの合図が来たら起きてから渡す](0147-drain-waiting-inputs-together-and-defer-them-on-sleep.md) | Accepted |
| 0148 | [個人のページにモデルの使用量とドル換算の目安を日ごとに出す](0148-show-daily-model-usage-and-estimated-cost-on-the-personal-page.md) | Accepted（一部を [ADR-0150](0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) で置き換え） |
| 0149 | [サブエージェントのモデルはオーナーが既定を選び、本体が仕事ごとに替えられる](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md) | Accepted |
| 0150 | [backend の metrics にモデル別の使用量の累計と Claude の枠の使用率を出す](0150-expose-model-usage-totals-and-claude-limits-in-metrics.md) | Accepted |
| 0151 | [配置は `pi-claude-bridge` に限って小さなパッチを当ててよい](0151-allow-deployments-to-patch-pi-claude-bridge.md) | Accepted |
| 0152 | [Claude bridge の候補は Opus と Sonnet の新しい 2 版ずつと、選択中の版にする](0152-offer-the-two-newest-opus-and-sonnet-versions-and-keep-selections.md) | Accepted |
| 0153 | [印の付いたモデルがツールを呼び続けたら、runner がターンを終える](0153-stop-tool-loops-for-marked-models.md) | Accepted |
| 0154 | [夜に日記を要約し、最近の出来事と習慣を本体のセッションに引き継ぐ](0154-carry-recent-events-and-routines-into-the-main-session.md) | Accepted（一部を [ADR-0160](0160-keep-who-did-or-said-what-in-memory.md) で置き換え） |
| 0155 | [日中の会話では本人が返事と引き受ける仕事を決め、裏方がその仕事をする](0155-separate-the-residents-voice-from-background-work.md) | Accepted（一部を [ADR-0159](0159-share-daytime-tools-between-the-resident-and-the-helper.md) で置き換え） |
| 0156 | [家に戻せるのはオーナーだけとし、初回登録時に家を離れた状態を選べるようにする](0156-only-the-owner-can-bring-an-agent-back-and-agents-can-start-outside.md) | Accepted |
| 0157 | [一括配送の二つの待ち時間をバッチごとに一度ずつ独立に選ぶ](0157-choose-both-batch-waits-once-per-batch.md) | Accepted |
| 0158 | [sandbox の重い依存を別の image に分け、index の digest で固定する](0158-pin-the-sandbox-base-by-index-digest.md) | Accepted |
| 0159 | [日中の声で本人と裏方の両方に通常の道具を渡せるようにする](0159-share-daytime-tools-between-the-resident-and-the-helper.md) | Accepted |
| 0160 | [日記、トピック、要約に誰が何をしたか、誰の言葉かを残す](0160-keep-who-did-or-said-what-in-memory.md) | Accepted |
| 0161 | [整理係が毎晩、記憶の目次を書き、古い話題を見直し、大きいファイルを分ける](0161-index-tidy-and-split-memory-at-night.md) | Accepted（未実装） |

0041 は欠番である。main に、この番号の ADR のファイルは作られていない。マージされていない提案（Signal の受信プラグイン）がこの番号を使っているので、新しい ADR には使わない。
