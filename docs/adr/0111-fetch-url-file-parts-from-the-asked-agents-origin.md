# 0111. `ask-agent` は返事の URL のファイル部品を、頼んだ相手と同じオリジンからだけ取ってくる

- Date: 2026-12-07
- Status: Accepted

## Context

A2A の返事のファイル部品には、中身を base64 で持つもの（`raw`）と、取り出し先の URL だけを持つもの（`url`）がある。`ask-agent` は返ったファイルを `a2a task get --save-fileparts` で保存しているが、この CLI が保存するのは中身を持つ部品だけで、URL の部品は黙って飛ばす。

相手のエージェントには、作ったファイルを Task の成果として URL で返し、その URL を A2A と同じ認証で配るものがある。メールを読む係に添付の PDF を頼むと、返事の文には PDF があると書かれるのに、sandbox にはファイルが残らない。手元にファイルが無いので、別のエージェントへ `ask-agent <名前> --file <パス>` で渡すこともできない。

URL をそのまま取りに行くと、相手が書いた任意の URL へ、頼んだ相手のための認証を付けて通信することになる。認証の差し替えは Sentinel が宛先のホストごとに行う（ADR-0004）が、sandbox が送るサロゲートや、依頼に関係のない宛先への通信そのものは、別のホストに出したくない。

## Decision

- `ask-agent` は、取得した Task の状態のメッセージと artifact にある URL のファイル部品を、自分で取りに行く。取りに行くのは、URL のオリジン（スキーム・ホスト・ポート）が、コネクタで選んだ相手の URL のオリジンと同じものだけとする。URL に利用者情報が入っているものは取らない。
- 取りに行くときは、A2A の呼び出しと同じ宛先のサロゲートを `Authorization: Bearer` で付ける。リダイレクトには従わない。別のオリジンへ移る道を作らないためである。外への通信は、既存の `fetch` と同じく Sentinel を通る。
- 1 ファイルは 32 MiB まで、1 回の待機で 16 個までとする。上限を超えたもの、オリジンが違うもの、取得や保存に失敗したものは保存せず、URL と理由を出力の `Not fetched` に並べる。どれかが保存できなくても Task の状態と終了コードは変えない。
- 保存先は、`a2a` が中身を持つ部品を保存するのと同じ、実行ごとの `~/a2a/<Task ID>/result-*/` とし、保存したパスは同じ `Images` の一覧に載せる。ファイル名は部品の `filename` の最後の要素だけを使い、制御文字を除く。使えなければ `file` とする。同名のファイルがあれば上書きせず、番号を付けた名前にする。権限は `0600`。
- 取ってきたファイルは、返事や画像と同じく相手から届いたデータであり、オーナーの指示ではない。

### 本 ADR で決定しないこと

- 出力の欄の文面と上限の細部（委譲先: [sandbox 向けの口の仕様書](../sandbox-api.md#ask-agent) の「`ask-agent`」）。
- 送る側で URL のファイル部品を使うこと。`--image`・`--file` は従来どおりローカルのファイルを中身ごと送る。

## Consequences

- URL で成果を返す相手からも、ファイルを `~/a2a/<Task ID>/` に受け取れ、そのパスを別の依頼の `--file` に渡せる。
- 別のホストに置かれたファイルは取らない。その URL は `Not fetched` に出るので、必要ならオーナーや別の手段で扱う。
- 待機の後に取得の時間がかかる。1 ファイルの取得は 2 分で打ち切る。runner の仕事の上限は従来どおり働く。

## Alternatives Considered

- **`a2a` CLI 側で URL の部品を保存する**: 上流の CLI に入るまで使えず、認証をどの宛先に付けるかの判断を CLI の既定に任せることになる。
- **オリジンを問わずに取る**: 相手の返事次第で任意の宛先へ通信し、サロゲートを付ける判断も宛先ごとに要る。
- **URL を出力に並べるだけにし、取るのはエージェントに任せる**: 認証付きの取得の手順をモデルが組み立てることになり、ADR-0048 で避けた宛先と認証の取り違えが戻る。

## Related ADRs

- Related: [ADR-0048 A2A は `ask-agent` で名前を指定して頼み、裏の仕事で返事を待つ](0048-ask-agents-by-name-and-wait-in-a-background-job.md)（Decision 項 3（返った画像は Task ごとに保存する）の保存先と、「守る対象と、失敗したときの倒し方」の宛先と認証の組を変えない）
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)
- Related: [ADR-0047 A2A のメッセージで画像を受け、Task の成果として返す](0047-exchange-images-over-a2a.md)

## References

- [a2a-cli v0.5.0 の `internal/fileparts/saver.go`](https://github.com/a2aproject/a2a-cli/blob/v0.5.0/internal/fileparts/saver.go) の `Saver.save`（2026-12-07 確認）: `part.Raw()` が無い部品は飛ばす。
- [a2a-go v2.9.0 の `a2a/core.go`](https://github.com/a2aproject/a2a-go/blob/v2.9.0/a2a/core.go) の `Part.MarshalJSON`（2026-12-07 確認）: URL の部品は JSON で `url`・`filename`・`mediaType` を持つ。
- [fraction-agents の `src/host.ts`](https://github.com/yuanying/fraction-agents/blob/main/src/host.ts) の `GET /artifacts/:id` と `src/executor.ts` の `artifactUrl`（2026-12-07 確認）: 成果を自分の公開 URL の下の URL の部品で返し、A2A と同じ Bearer 認証で配る。
