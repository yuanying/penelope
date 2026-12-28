# 0152. Claude bridge の候補は Opus と Sonnet の新しい 2 版ずつと、選択中の版にする

- Date: 2026-12-28
- Status: Accepted（未実装）

## Context

配置が用意する拡張 `pi-claude-bridge` は、Pi の Anthropic のモデル一覧をもとに Claude のモデルを登録する。一方、runner は個人ページに出すモデルの ID をコードに列挙している。拡張が Sonnet 5.6 を登録しても、Sonnet の候補は runner に書いた 5.5 だけである。候補を 1 つ足すだけで penelope のリリースが要る。

拡張は Opus と Sonnet の古い版に加え、利用に特別な許可が要る Mythos も登録する。先頭に並ぶのは Fable である。新しい版を試した後で一つ前の版に戻せるようにしつつ、ほかの系列や使わなくなった古い版まで候補に並べたくない。

## Decision

### 1. Opus と Sonnet を系列ごとに新しい 2 版まで選ぶ

配置が Claude bridge を有効にし、認証の設定が揃い、拡張を読み込めたときだけ、runner は拡張が `claude-bridge` に登録した利用可能なモデルから候補を選ぶ。個々の ID は列挙しない。

- ID 全体が `claude-<系列>-<major>-<minor>` の形で、系列が `opus` か `sonnet` のものに限る。日付つきの ID、版を読み取れない ID、Fable・Haiku・Mythos などほかの系列は出さない。
- 系列ごとに `major`、同じなら `minor` を十進整数として比べ、大きい順に 2 版まで取る。たとえば 5.10 は 5.9 より新しい。登録順にはよらない。

### 2. 選択中の版は新しい 2 版から外れても残す

項 1 で版を比べたモデルのうち、同じ配置で次のいずれかに選ばれているものは、新しい 2 版に加えて候補に残す。

- オーナーが保存した日中のモデル、夜の照合係と整理係のモデル、サブエージェントの既定のモデル。
- 本体が仕事ごとに明示したサブエージェントのモデル。続きを待つ間や runner の再起動後も、指定を替えるか外すか、そのサブエージェントを閉じるまで残す。過去に使っただけの版は数えない。

個人ページと、本体がサブエージェントの仕事に指定できる候補は同じにする。選択中でも拡張が登録しなくなった版は候補に出さない。設定や指定は消さず、その版を使うターンや夜の段を失敗としてオーナーに見せる。サブエージェントの失敗は本体にも知らせる。別の版や既定で代用しない。

### 3. 版を上げても既定と選択は替えない

配置が bridge や Pi の版を上げ、拡張が Opus や Sonnet の新しい版を登録したら、runner は候補の一覧だけを更新する。既定も選択も自動では替えない。runner 自身は拡張を更新しない。OpenAI など配置の `models.json` に書くモデルの扱いは変えない。

### 本 ADR で決定しないこと

- 新しいモデルにどう気づき、いつ bridge や Pi の版を上げるか（委譲先: 配置のオーナー）。

## Consequences

- 候補の追加だけを目的に penelope をリリースする必要がなくなる。今回確認した組み合わせでは、個人ページに Opus 5.5・5.6 と Sonnet 5.5・5.6 が並ぶ。本体もサブエージェントの既定にかかわらず、新たに Sonnet 5.6 を仕事に指定できる。
- 古い版で仕事を続けられる一方、その仕事だけで指定した版も個人ページや別の仕事で選べる。どの設定や仕事でも選ばなくなると、その古い版は選び直せなくなる。

## Related ADRs

- Supersedes（一部）: [ADR-0125 Claude bridge は image に入れず、配置が用意した拡張を読む](0125-load-claude-bridge-from-the-deployment.md) の Decision 項 2（同じ設定画面で選ぶ）のうち、候補を特定の ID に限る点。項 5（失敗はオーナーに見せ、自動でモデルを替えない）は維持する。
- Related: [ADR-0149 サブエージェントのモデルはオーナーが既定を選び、本体が仕事ごとに替えられる](0149-choose-a-default-and-override-the-model-for-each-sub-agent.md) の Decision 項 1（オーナーが既定を選び、本体が仕事ごとに指定する）と項 2（指定した欄だけを残し、指定のない欄は毎ターン決める）。

## References

いずれも 2026-12-28 確認。

- [pi-claude-bridge 0.13.4](https://www.npmjs.com/package/pi-claude-bridge/v/0.13.4) の `src/index.ts` の `MODELS` と `src/models.ts` の `buildModels`・`GATED_MODELS`。[pi-ai 1.11.0](https://www.npmjs.com/package/@earendil-works/pi-ai/v/1.11.0) の `dist/providers/data/anthropic.json` のモデルを `buildModels` に渡して、登録対象の ID と並びを確認した。
- runner の [`CLAUDE_BRIDGE_MODELS`](../../packages/runner/src/claude-bridge.ts)、[`openSession` の `checkExtensions`](../../packages/runner/src/pi.ts)、[`TurnModels` の `offered`・`report`・`applySubAgent`](../../packages/runner/src/model-settings.ts)、[`SubAgents` の `admit`・`restore`・`close`](../../packages/runner/src/subagents.ts)（候補の制限と仕事ごとの指定の寿命）。
- [UI 向けの API の仕様「設定」](../ui-api.md#設定)、[sandbox 向けの口の仕様「モデルの設定」](../sandbox-api.md#モデルの設定)、[Kubernetes 配置の手引き「Claude bridge」](../../deploy/kubernetes/README.md#claude-bridge任意)。
