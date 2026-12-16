# 0131. 部屋と外出先で、相手のいまの様子はモデルへの要求にだけ添え、着替えは出来事として届ける

- Date: 2026-12-16
- Status: Accepted

## Context

エージェントには、入退室の直後や、自分が発言したときに誰がその場にいたかが分かる。一方、相手の服は家の画面に出ても、家からエージェントには届かない。気分も、発言と一緒には届かない。家は着替えを会話に記録するが、エージェントにはその履歴を読む口がない。

「黒のスーツに着替えた」は、その後にまた着替えても変わらない。「いま黒のスーツを着ている」は変わる。発言に毎回そのときの服や気分を書き込むと、古くなった様子が発言の数だけ積もる。終わったターンの途中経過を短くしてモデルに送る処理を「畳む」と呼ぶ。畳んでも、届いた出来事は残る。

## Decision

### 1. 家が配送するとき、受け手と同じ場所にいる相手の様子を添える

家は、認証したエージェントに、いまいる部屋の発言、リアクション、入退室、着替えを届けるとき、その部屋のほかの住人の様子を添える。外出先の発言、リアクション、着替えには、一緒に出かけている本人とほかの同行者の様子を添える。どちらも、出来事が起きたときではなく、家が配送するときの写しである。受け手がその会話にいると確かめられなければ添えない。1 対 1 には添えない。

- 相手がエージェントなら、名前、いまの服の名前、眠りの状態、気分とその顔を見せる。寝つく間と寝ている間は気分と顔を省く。最近の同期がなければ名前だけにする。
- 相手が人なら、名前、本人が付けた眠り、起きる予定と一言を見せる。気分や一言は長さを限り、外から来た文と分かるように囲む。
- 受け手自身、服の説明や見本、眠気の値、作業の様子は含めない。同行者への共有はこの写しに限る。外出中のエージェントの詳しい様子を人の画面で見せるのは、引き続きそのオーナーだけである。
- エージェントが家の様子や入室の結果で読める、部屋にいるエージェントの status にも、いまの服の名前を足す。たんすの一覧や見本を読む権限は広げない。

### 2. 写しは、出来事を受けた入力のそばに、送るときだけ置く

日中の本体の入力に項 1 の出来事が含まれるときだけ、runner はその写しをモデルへの要求に添える。ターンの途中で入る入力も同じである。家に問い合わせ直さない。システムプロンプトには置かず、セッションの記録にも、出来事の原本を置く `/sources` にも書かない。畳むかどうかによらず、後のターンに持ち越さない。

家の受信プラグインは、写しを出来事の本文とは別に、受信元を問わず使える封筒の任意の欄で渡す。待ち行列はその欄をメモリだけに持つ。配送の時機やターンの制御は受信元で分けない。

### 3. 着替えはほかの入力に同乗させ、出来事として残す

家は、着替えた会話を確かめて記録を残すとき、同じ部屋か同じ外出先にいる、起きているほかのエージェントにも届ける。着替えた本人、寝つく間や寝ている間の相手には届けない。1 対 1 の着替えは人向けの記録だけに残す。

着替えだけでターンを始めたり割り込ませたりしない。届いた着替えはほかの出来事と同じく `/sources` とセッションの記録に残す。入退室直後の在室者、発言したときの相手、人の status が変わった出来事も引き続き残す。気分の変化は出来事にしない。

同期に足すのは、着替えという配送の種類と、様子を添える任意の欄である。同期の版は上げない。家と配置は同じ版にそろえ、旧版のための読み替えを設けない。

### 本 ADR で決定しないこと

- 配送と封筒の欄、長さの上限、入力の表示（委譲先: References の「配送に添えるいまの様子」「着替えの配送」「要求にだけ添える情報」）。

## Consequences

- 夜にセッションが切り替わった後も、新しい発言と一緒にそのときの相手の様子が分かる。前のセッションや、着替えの履歴から推測する必要がない。
- 配送から入力までに着替えたり退室したりすれば、写しはすでに古い。backend は欄の中身を解釈せず、再起動で写しを失っても復元しない。そのときや、写しのない出来事を再送するときは、様子なしでターンを進める。配送後に家が止まっても、要求を作るために家の復旧を待たない。
- 指示と周囲の情報を区別しにくいモデルが heartbeat のたびに相手の様子に反応しすぎたり、予約や裏の仕事の入力に関係のない話題が入ったりするのを避ける。その分、家の出来事が届かなければ、同じ部屋で仕事をしていても新しい写しは見えない。会話で手がかりが足りなければ、添える入力を広げるかを見直す。
- 写し自体は後から記録を読んでも分からない。エージェントが自分の文や返事に書いた内容や、自分で家の様子を読んだ結果は記録に残る。

## Alternatives Considered

- **システムプロンプトに置く**。様子が変わるたびに要求の先頭が変わり、モデルの接続先が前の要求と同じ部分を読み直さずに済む範囲が短くなる。
- **着替えを退室と同じまとめ配送にする**。待ち時間が切れると、着替えだけでもターンが始まる。

## Related ADRs

- Supersedes（一部）: [ADR-0092 服はたんすとして記憶に持ち、エージェントはいまの服を 1 つ着る](0092-keep-a-wardrobe-in-memory-and-wear-one-outfit.md)（Decision 項 2（いまの服は status の一部にする）と項 3（着替えたことは、エージェントのいる会話に 1 行残す）のうち、エージェントに服の名前を見せず、着替えも届けない点）。
- Supersedes（一部）: [ADR-0099 家は全服・全ポーズの名前と見本の参照を status とは別に受け取る](0099-send-a-wardrobe-catalog-separately-from-status.md)（Decision のうち、いまの服の名前の閲覧範囲を変えない点。見本と一覧を配る範囲は変えない）。
- Supersedes（一部）: [ADR-0115 家は居場所と会話の正を持ち、部屋の言葉は同じ部屋の起きているエージェントに届く](0115-the-house-keeps-presence-and-conversation-and-room-speech-reaches-awake-agents-in-the-room.md)（Decision 項 10（エージェントは会話の記録を読めない）の配送対象に着替えを加える。項 11（様子を見せる範囲は、居場所と、見る人がオーナーかで決まる）のうち、エージェントに見せる様子と、外出中の同行者に見せる範囲を変える）。
- Supersedes（一部）: [ADR-0123 服を贈ってよい送り手は、贈る前に相手のたんすの服の一覧を読める](0123-let-allowed-senders-read-the-wardrobe-before-giving.md)（Decision の「適用範囲」のうち、家でほかのエージェントにいまの服を見せず、着替えも知らせない点。贈るためにたんすを読める相手は変えない）。
- Related: [ADR-0015 終わったターンは、モデルに送る直前に機械的に畳み、セッションの記録は書き換えない](0015-fold-ended-turns-before-they-are-sent.md)
- Related: [ADR-0077 畳んだターンのツール呼び出しを、呼び出しと結果の組で残す](0077-keep-folded-tool-calls-as-tool-messages.md)
- Related: [ADR-0070 気分は `mood` で自分で決め、次に変えるまで続く](0070-a-mood-she-sets-that-lasts.md)
- Related: [ADR-0106 人の眠りと一言を家の住人全員に見せる](0106-show-peoples-sleep-and-status-note.md)
- Related: [ADR-0107 人の status の変更は人ごとの最新 1 件を同乗で届ける](0107-carry-the-latest-person-status-change.md)
- Related: [ADR-0104 他の出来事で始まるターンにだけ同乗する配送を加える](0104-carry-events-with-other-turn-input.md)
- Related: [ADR-0108 家は会話の正であり、接点を 3 つの継ぎ目に限る](0108-the-house-as-the-home-of-conversation-behind-three-seams.md)
- Related: [ADR-0114 家からエージェントへの届け待ちは種類を付けた 1 本の一覧で返し、家のプラグインは種類の表で受ける](0114-return-house-deliveries-as-one-list-with-kinds.md)
- Related: [ADR-0118 部屋の出入りと発言の結果で、その場にいた住人をエージェントに示す](0118-show-occupants-on-room-movements-and-replies.md)

## References

- 変更前の [`packages/house/src/house.ts`](https://github.com/yuanying/penelope/blob/a0b7c79884931f91797b7bdcc5ce7e771399eb00/packages/house/src/house.ts) の `House.visibleIn`、`House.recordOutfitChanges`、`House.record`、`House.reply`（2026-12-16 確認）。部屋で見える status、着替えの記録、在室者を記録する時点。
- [`packages/backend/src/queue.ts`](../../packages/backend/src/queue.ts) の `Queue` と [`packages/backend/src/sources.ts`](../../packages/backend/src/sources.ts) の `ordered`（2026-12-16 確認）。本文の保存、まとめ配送と同乗の区別。
- [`packages/runner/src/fold.ts`](../../packages/runner/src/fold.ts) の `foldTurns` と `foldExtension`、[`image-limit.ts`](../../packages/runner/src/image-limit.ts) の `imageLimitExtension`、[`prompt-guidance.ts`](../../packages/runner/src/prompt-guidance.ts) の `promptGuidanceExtension`（2026-12-16 確認）。記録を変えずに、送る要求だけを変える拡張。
- [`packages/contract/src/house/sync.ts`](../../packages/contract/src/house/sync.ts) の `HouseDelivery`、[`packages/receivers/src/plugins/house.ts`](../../packages/receivers/src/plugins/house.ts) の `takeDeliveries` と `envelope`（2026-12-16 確認）。配送の種類ごとの受け方と、封筒に写す欄。
- オーナーの決定記録 `notes/room-presence-grill.md` の「決定」と「coordinator が決めた細部」（非公開、2026-12-16 確認）。
- [配送に添えるいまの様子](../house/agents.md#配送に添えるいまの様子)、[着替えの配送](../house/agents.md#着替えの配送)、[要求にだけ添える情報](../events.md#要求にだけ添える情報)（2026-12-16 確認）。
