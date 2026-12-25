# 0142. kubectl の期限付きの権限も住人が申請し、token は応答と別に Sentinel に渡す

- Date: 2026-12-25
- Status: Accepted（未実装）

## Context

オーナーは手元の道具で住人に kubectl の権限を期限付きで渡せるが、住人から申請できるのは `ssh` だけである。`ssh` では証明書を応答に入れ、出来事に添付する。kubectl で使う token は、それだけで権限を使える秘密である。応答に入れると backend に残り、sandbox からも読めてしまう。

## Decision

### 1. 申請と応答に種類 `kube` を足す

住人は権限を一つ名指しで申請する。backend は権限の一覧を持たず、名前を運ぶだけである。コンソールと家の窓口では申請を見せるだけにし、オーナーは手元の道具で答える。許すときは権限の名前と、住人の kubeconfig で使う接続設定（context）の名前を出来事で知らせる。添付はない。

`ssh` と違い、sandbox で鍵を作らず、鍵の置き場も要らない。同じ権限でも作業や必要な時間が違うので、応答待ちの間にも別の申請として頼める。

### 2. 許可を守るのはクラスタの API server である

配置が決めた別の道で token を Sentinel にだけ届ける。応答、`/sources`、家、sandbox には token を出さない。Sentinel は登録した API server への要求でだけ、sandbox に置いた代わりの値（サロゲート）を token に差し替える。token を読めなければ要求を送らない。API server が token を確かめ、許された操作だけを通す。backend が「許した」と偽っても、有効な token が無ければその権限は使えない。

手元の道具は token を届け先に書き、発行の記録が答える申請と一致することを確かめてから、許す応答を送る。確かめられなければ許す応答を送らない。応答だけが失敗したときは同じ応答を送り直し、権限を渡し直さない。

### 本 ADR で決定しないこと

- 申請、応答、出来事、表示の欄は「期限付きの許可の仕様」で決める。
- 誰に何を許すか、token の発行、配送、取り消しは配置側の「kubectl の一時的な権限の仕様」に従う。申請なしでオーナーから渡す道も変えない。

## Consequences

- 住人は `ssh` と同じ口で頼み、秘密を受け取らずに答えを読める。
- 応答と token の到着順は保証できない。許す応答が先に届くことも、応答が届かないまま sandbox から権限を使えることもある。許可の期限はその間も進む。

## Related ADRs

- Supersedes（一部）: [ADR-0138 期限付きの許可は住人が backend に申請し、オーナーはコンソールで見て手元の道具で答える](0138-ask-the-owner-for-time-limited-access-and-answer-outside-the-pod.md) の Decision 項 4（応答は出来事で届け、使うものは書き換えられない場所に置く）の添付を `ssh` に限り、項 5（許可は種類で分け、応答に秘密を入れない）の種類に `kube` を足す。
- Related: [ADR-0004 本物の鍵は Sentinel が持ち、鍵の出どころは差し替えられる口にする](0004-the-sentinel-keeps-the-keys-through-a-replaceable-source.md)
- Related: [ADR-0141 期限付きの許可の申請は家の窓口でも見せて知らせ、答えは手元の道具に限る](0141-show-time-limited-access-requests-at-the-house-desk.md)

## References

いずれも 2026-12-25 確認。

- [期限付きの許可の仕様](../access.md#種類を足す)「種類を足す」、[`ACCESS_KINDS`](../../packages/contract/src/access.ts)、[`AccessRequests.respond` と `close`](../../packages/backend/src/access.ts)。種類の検査、応答の保存と添付。
- [Sentinel の設定と記録の仕様](../sentinel-config.md#鍵の差し替え)「鍵の差し替え」。鍵を読めないときの扱い。
- 配置のリポジトリ（非公開）の `docs/kube-grant.md`「kubectl の一時的な権限の仕様」の「発行の口」「渡す順」「Sentinel と sandbox」。申請なしで渡す道、token の検証、届け先への書き込みと反映の遅れ。
