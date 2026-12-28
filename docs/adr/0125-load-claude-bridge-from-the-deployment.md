# 0125. Claude bridge は image に入れず、配置が用意した拡張を読む

- Date: 2026-12-12
- Status: Accepted（一部を [ADR-0149](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md)・[ADR-0151](0151-allow-deployments-to-patch-pi-claude-bridge.md)・[ADR-0152](0152-offer-the-two-newest-opus-and-sonnet-versions-and-keep-selections.md) で置き換え）

## Context

オーナーは、1 つの配置で Claude のサブスクリプションを使い、個人のページの既存の設定から Opus と Sonnet を選びたい。標準の sandbox は Pi を動かすが、Pi のモデル定義だけでは Claude Agent SDK を使う provider を足せない。`pi-claude-bridge` はその provider を登録し、SDK が同梱する Claude Code を子プロセスで動かす。現在のオーナーの拡張の置き場は、夜の照合係と整理係では読まない。

- **通信:** 隔離した HOME と作りものの OAuth トークンで試した。`HTTPS_PROXY` を通るローカルの TLS 受け口で観測した宛先は `api.anthropic.com` だけだった。bridge 経由の起動時の設定・ポリシー取得とモデル要求では、サロゲートは `Authorization: Bearer` にだけあり、`x-api-key` にはなかった。SDK 単体の既定では、同じホストへの bootstrap、評価、テレメトリも見えた。bridge 経由ではその通信は観測しなかった。`NODE_EXTRA_CA_CERTS` を外すと試作 CA の証明書を拒んだ。指定するとモデル要求が届き、現行 Sentinel の Bearer 差し替えを通した試作では上流の受け口が別のダミー鍵を受け取った。
- **モデル:** runner と同じ Pi の `getAvailable` で、拡張を読む前と、読んだ後にセッションへ結び付ける前は 0 件、結び付けた後は bridge の候補が 16 件だった。Opus と Sonnet の指定した 2 件を選び出せた。ファイル操作に絞ったセッションでも模擬応答が返り、受け口では Pi のシステムプロンプトの目印と、Pi から渡した `read` の MCP ツールを確認した。模擬の 401 と 429 は Pi のモデルエラーになった。429 だけで契約の利用枠が尽きたかは分からない。
- **容量:** Linux x64 glibc で、同じ Pi に bridge を足す前後の npm 展開サイズを 1 組測った。増分は約 365 MB で、約 342 MB は SDK のネイティブパッケージだった。Pi のピア依存も含む独立したインストール先は約 491 MB で、その置き場から runner 側の Pi で拡張を読み、模擬応答が返ることも確かめた。どちらもキャッシュを含まない展開サイズで、arm64 は測っていない。

Anthropic は製品やサービスへの同梱に条件を設け、第三者が利用者の Claude.ai 資格情報を保管・中継することを認めていない。一方で、本人が未改変の Claude Code に自分のサブスクリプションでサインインする場合を区別している。利用枠の前提も原文で “ordinary, individual usage of Claude Code and the Agent SDK” としている。penelope の公開 image にバイナリを入れると、不特定の第三者に配ることになる。試作では Anthropic にモデル要求を送っておらず、本人の認証と課金先は未確認である。

## Decision

オーナー自身が管理する配置で、本人の資格情報と利用枠を本人のためだけに使う場合に限る。他のユーザーに Claude.ai のログインや利用枠を提供しない。配置での使用が Anthropic の利用条件に沿うことをオーナーが確認できない場合は、有効にしない。

1. **配置が拡張を用意する。** penelope の image には bridge も Claude Code も入れず、派生 image も配布しない。オーナーの配置が Pod を起こすときに、版とパッケージの integrity を固定して未改変の配布物を npm から取得する。インストール先は Pod ごとの一時 volume とし、sandbox には読み取り専用で渡す。runner は取得や自動更新をしない。
2. **同じ設定画面で選ぶ。** 有効化は配置が明示する。runner が所定の場所から拡張を読み、`claude-bridge/claude-opus-5-5` と `claude-bridge/claude-sonnet-5-5` だけをこの provider の候補とする。日中の選択は本体・サブエージェント・夜の振り返りに適用する。照合と整理にも夜の別指定がなければ日中の選択を使い、オーナーが別指定を保存したときはその選択に従う。ほかの provider の候補と夜の道具の制限は変えない。
3. **プロンプト・道具・記憶は Pi と runner が持つ。** Claude Code のプリセットを前置きせず、Pi のシステムプロンプトを渡す。Claude Code 独自の道具・外部 MCP・auto memory は使わない。MCP は Pi がそのセッションで許した道具の橋渡しにだけ使う。Claude Code のセッションは sandbox の永続 HOME に、Pi の正本と紐づく補助の記録として置く。日中から翌日へ Claude Code のセッションを独立に引き継がない。
4. **本物のトークンは Sentinel だけが持つ。** オーナーが sandbox の外で作った更新用資格情報を伴わない長期トークンを、配置の Secret から Sentinel にだけ渡す。sandbox はサロゲートだけを受け取る。Sentinel は `api.anthropic.com` の HTTPS の Bearer だけを差し替える。別のホストでの差し替え、対話ログイン、別の認証・上流への切り替えは行わない。設定が揃わなければ新規選択の候補に載せず、鍵が読めない要求は上流へ送らない。トークンやサロゲートを活動の記録・通知・ログに残さない。
5. **失敗はオーナーに見せ、自動でモデルを替えない。** 枠切れ・認証失敗・設定が失われて選択済みの bridge モデルが使えないときは、そのターンや夜の段を失敗として backend に報告する。オーナーは個人のページの未確認の失敗の表示から理由を見られる。Pi の対話通知やモデルによる返事には頼らない。オーナーが設定を替えるか、配置側で認証を直す。夜の段の失敗後に次の段へ進む扱いは変えない。

### 本 ADR で決定しないこと

- 配置の設定名、拡張と補助記録の置き場所、npm の版の固定方法（委譲先: Kubernetes 配置の手引き「Claude bridge」）。
- 実資格情報での試験と課金の確認（委譲先: 配置のオーナー。利用条件の確認先は References の Anthropic の資料）。

## Consequences

標準 image と release は変わらない。使う配置だけが Pod を作るたびに取得の時間と一時ディスクを使う。バイナリは HOME やそのバックアップに入らないが、Pi と Claude Code の両方のセッション記録は HOME に残る。bridge を選んだセッションの入力は Anthropic に送られ、オーナーが別の場所で使う Claude と利用枠を共有する。枠や認証に問題がある間は、そのモデルを選んだターンを続けられない。

## Alternatives Considered

- 公開 image に同梱する案は採らない。標準 image と別にしても、不特定の第三者へのバイナリ配布になる点は変わらない。
- HOME にインストールする案は採らない。バイナリを永続化・バックアップせず、版の異なる Pod で使い回さない。
- オーナーの拡張の置き場を使う案は採らない。現在の置き場は夜の係では読まず、その扱いは変えない。
- 本物のトークンを sandbox へ渡す案は採らない。sandbox のプロセスや作業ファイルから本物のトークンを読めるようにしない。

## Related ADRs

- Superseded by（一部）: [ADR-0152 Claude bridge の候補は Opus と Sonnet の新しい 2 版ずつと、選択中の版にする](0152-offer-the-two-newest-opus-and-sonnet-versions-and-keep-selections.md) の Decision 項 1（Opus と Sonnet を系列ごとに新しい 2 版まで選ぶ）と項 2（選択中の版は新しい 2 版から外れても残す）。本 ADR の Decision 項 2（同じ設定画面で選ぶ）のうち、候補を特定の ID に限る点。
- Superseded by（一部）: [ADR-0151 配置は `pi-claude-bridge` に限って小さなパッチを当ててよい](0151-allow-deployments-to-patch-pi-claude-bridge.md) の Decision 項 1（配置が取得した `pi-claude-bridge` だけにパッチを当ててよい）。本 ADR の Decision 項 1（配置が拡張を用意する）のうち、取得後も bridge を未改変のまま使う点。Claude Code と Agent SDK は改変しない。
- Superseded by（一部）: [ADR-0149 サブエージェントのモデルはオーナーが既定を選び、本体が仕事ごとに替えられる](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md) の Decision 項 1（オーナーが既定を選び、本体が仕事ごとに指定する）。本 ADR の項 2 のうち、サブエージェントにも日中の選択を適用する点。bridge が使えないときの扱いは変えない。
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)
- Related: [ADR-0011 sandbox の image は開発の一式を持ち、汎用のユーザーの HOME で作業する](0011-a-full-dev-image-and-a-generic-user-home.md)（image と HOME の使い分けを保つ）
- Supersedes（一部）: [ADR-0043 モデルと思考の深さはオーナーが設定画面で選ぶ](0043-the-owner-picks-the-model-and-thinking-level-in-the-web-ui.md) の Decision 項 3（各ターンでの設定の適用）のうち、保存済みのモデルが候補から外れたときに既定に戻す扱いを bridge に限って置き換える。
- Supersedes（一部）: [ADR-0044 夜は記憶を原本と照合してから整理し、週に一度は棚卸しする](0044-check-memory-against-records-before-nightly-organization.md) の Decision 項 5（夜の係にだけ別のモデルを手で選べるようにする）のうち、指定したモデルが使えないときに日中のモデル設定に戻す扱いを bridge に限って置き換える。
- Related: [ADR-0110 サブエージェントのセッションにもオーナーの拡張を読み込む](0110-load-owner-extensions-in-sub-agent-sessions.md)（bridge は専用の置き場から読み、オーナーや記憶の拡張の読み込み範囲は変えない）

## References

- K0 のローカル試作（2026-12-12 実測）。Pi 1.8.0、pi-claude-bridge 0.13.3、Claude Agent SDK 0.3.321、Claude Code 2.1.321。ローカルの CONNECT・TLS 受け口と模擬 SSE・401・429、同じ Pi での `ModelRuntime.getAvailable`、テスト用の接続先を渡した現行 Sentinel を使用。`du -sb node_modules` は追加前 125,665,291 B、追加後 490,808,163 B。別ディレクトリで対象のネイティブパッケージを直接固定して `npm ci --omit=dev --omit=optional --ignore-scripts` した場合は 490,808,139 B。
- [pi-claude-bridge 0.13.3 の README「Configuration」「Session history」](https://www.npmjs.com/package/pi-claude-bridge/v/0.13.3) と同版 npm パッケージの `src/config.ts` の `loadConfig`、`src/index.ts` の provider 登録と `queryOptions`、`src/cc-child.ts` の `ccChildEnv`（2026-12-12 確認）。
- Claude Code Docs の [Authentication「Generate a long-lived token」](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)、[Enterprise network configuration](https://code.claude.com/docs/en/network-config)、[Legal and compliance「License」「Authentication and credential use」](https://code.claude.com/docs/en/legal-and-compliance)（2026-12-12 確認）。
- [runner の `openSession`](../../packages/runner/src/pi.ts)、[モデル設定の `TurnModels`](../../packages/runner/src/model-settings.ts)、[Sentinel の設定と記録の仕様「鍵の差し替え」](../sentinel-config.md#鍵の差し替え)、[UI 向けの API の仕様「まだ見ていない失敗と『見た』」](../ui-api.md#まだ見ていない失敗と見た)（2026-12-12 確認）。
- [Kubernetes 配置の手引き「Claude bridge」](../../deploy/kubernetes/README.md#claude-bridge任意)
