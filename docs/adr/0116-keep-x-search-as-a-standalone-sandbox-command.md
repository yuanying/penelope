# 0116. X 検索は sandbox の独立したコマンドにする

- Date: 2026-12-09
- Status: Accepted

## Context

エージェントは X の投稿を調べるとき、`x-search` でモデルのプロキシに質問を送り、Grok に X を検索させる。コマンドは答えの抜粋と、根拠を確かめるための投稿 URL を返す。検索は質問を出したときだけ実行し、X からの通知を受け取るものではない。

`x-search` は runner の package に置かれていたが、ターンの処理やセッションの状態を使わない。検索のために runner を起動する必要はなく、待ち時間の扱いも通常の裏の仕事と同じである。検索先の認証も、配置が持つ既存のコネクタで足りる。

## Decision

- X 検索は sandbox の独立したコマンドにする。エージェントは裏の仕事として呼び、結果は通常の仕事の完了通知で受け取る。runner の組み込みツールにも、出来事を受け取る receivers のプラグインにも足さない。
- 宛先と認証は配置のコネクタが持つ。Sentinel にはホストの登録と既存の鍵の差し替えを使う。X 検索を判定する Sentinel のプラグインは作らない。

### 守る対象と、失敗したときの倒し方

- 守る対象は本物の鍵である。コマンドはサロゲートを Bearer として送り、Sentinel が登録したモデルのプロキシへの通信でだけ配置の資格情報に差し替える。xAI の資格情報はプロキシ側が持つ。どちらも sandbox に置かない。
- コマンドは配置で設定した宛先にだけ送る。設定が無いか不正なら送らない。認証を拒まれても別の宛先や鍵を試さず、リダイレクトをたどらない。
- 検索結果に現れたサロゲートは、抜粋にも保存する応答にも残さない。検索結果と引用は、外から来た情報として扱う。

### 本 ADR で決定しないこと

- 検索先のホスト、モデル、資格情報の選択（委譲先: Pod の形の仕様「X 検索」に従う配置のコネクタ設定）
- コマンドの引数、出力と設定の形（委譲先: image の `x-search` skill と Pod の形の仕様「X 検索」）

## Consequences

- X 検索を使わない配置も、同じ runner で動く。X 検索固有の処理を変えても、ターンの処理には手を入れない。
- コマンドは image に含まれるが、コネクタを設定していない配置では検索できない。設定した配置でも、モデルのプロキシが検索に対応しないか止まっていれば検索できない。ほかの経路へは送り直さない。

## Related ADRs

- Related: [ADR-0001 1 つの Pod に backend・Sentinel・sandbox・receivers を置き、Pi ごと sandbox の中で動かす](0001-one-pod-with-pi-inside-the-sandbox.md)（サービス固有の処理を本体に置かない）
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)（鍵とサロゲート）
- Related: [ADR-0020 コネクタは Sentinel の登録と使い方の文書の組にし、文書の一覧をシステムプロンプトに出す](0020-connectors-with-a-usage-document-listed-in-the-prompt.md)（配置で設定するコネクタ）
- Related: [ADR-0030 裏の仕事は runner が道具で起こし、終わったら出力の末尾を持つ出来事を本体に入れる](0030-background-jobs-run-by-the-runner-and-their-end-as-an-event.md)（長いコマンドと完了通知）

## References

- [`x-search.ts`](../../packages/sandbox-tools/src/x-search.ts) の `main`・`summarize`・`save`（2026-12-09 確認）: 検索要求、エラーの扱い、サロゲートの除去、結果の出力。
- [image の `x-search` skill](../../packages/runner/image/skills/x-search/SKILL.md) の「Search X with Grok」（2026-12-09 確認）: コマンドの使い方、配置の設定、検索結果の扱い。
- [Sentinel の設定と記録の仕様](../sentinel-config.md#鍵の差し替え) の「鍵の差し替え」（2026-12-09 確認）: Bearer サロゲートの差し替え。
- [Pod の形の仕様](../pod.md#x-検索) の「X 検索」（2026-12-09 確認）: 配置のコネクタで設定する項目。
