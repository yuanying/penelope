// The development house plays both sides through the normal APIs. Like a
// browser, the owner must keep a stream open while sending messages.
import type { HouseStreamEvents } from "@penelope/contract";
import { createApi } from "../src/model/api.ts";
import type { AgentId, FakeHouse } from "./house.ts";

// Alternating lines, starting with Lee. A second line from the same
// speaker starts with a plus sign.
const history: Record<AgentId, string[]> = {
  penelope: [
    "明日の朝、少し時間ある？",
    "あるよ。いつもの散歩の時間？",
    "うん。橋の向こうに新しいパン屋さんができたんだって。",
    "あ、青い扉のところだ。通るたびにいい匂いがしてたよ。",
    "みんなが起きる前に、朝ごはんを買いに行こう。まだ内緒ね。",
    "いいね。アキはくるみパンが好きだったよね。",
    "そうそう。あと、なつみには甘いのをひとつ。",
    "じゃあ、りんごのデニッシュにしようか。\n焼き上がりは朝 7 時だって。",
    "+待ち合わせは、いつもの橋のところでどう？",
  ],
  myao: [
    "そっちはもう落ち着いた？",
    "うん。窓辺にちょうどいい机を見つけたよ。",
    "この前話してた、海が見える部屋？",
    "そう！ 今日は夕方までずっと絵を描いてたんだ。",
    "どんな絵になったの？",
    "波打ち際に、小さな足あとがずっと続いてるの。",
    "見てみたいな。できたら送ってくれる？",
    "もちろん。明日、自然光で撮ってみるね。",
  ],
  aki: [
    "さっき貸してくれた本、読み終わったよ。",
    "早いね。最後、どうだった？",
    "あの手紙、最初から机の上にあったんだね。",
    "そうなんだよ。もう一度最初のページを見てみて。",
    "あ、絵にもちゃんと描いてあった！",
    "気づいた？ 私も二回目でやっと見つけた。",
    "続きもあるのかな。",
    "うん、次の巻も持ってるよ。明日持っていくね。",
  ],
  natsumi: [
    "今月の読書会のメモ、残ってる？",
    "うん。みんなのおすすめを一冊ずつ書き留めてあるよ。",
    "ありがとう。次の会は、春になってからかな。",
    "桜の頃だと、庭でお茶もできそうだね。",
    "いいね。しばらくお休みして、春にまた相談しよう。",
    "わかった。続きはそのときに。\nまた一緒に本を選ぶの、楽しみにしてるね。",
  ],
  sayaka: ["帰り道、ちょっと寄ってもいい？", "もちろん。商店街のほうを回ろうか。"],
  sora: ["今日はどこまで歩いたの？", "駅の向こうの公園まで。大きな銀杏の木があったよ。"],
};

export async function seedDms(house: FakeHouse, inner: string, origin: string, cookie: string) {
  // playEvening finishes one minute behind. The stop and return timers
  // compare the house's timestamps with the browser's clock.
  await house.advance(60_000);
  const awake = { mood: null, sleepiness: 20, sleep: { state: "awake" } } as const;
  await house.agent("sora").sync(awake);
  await house.agent("natsumi").sync(awake);
  await house.joinOuting("sayaka");
  await house.agent("sayaka").reply({ text: "もう少し海沿いを歩こうか。", expression: "happy" });

  const api = createApi((path, init) => fetch(inner + path, {
    ...init, headers: { ...init?.headers, origin, cookie },
  }));
  const stream = await fetch(inner + "/api/stream", { headers: { cookie, origin, accept: "text/event-stream" } });
  if (!stream.ok) throw new Error(`dev owner stream: ${stream.status}`);
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let first = "";
    while (!first.includes("\n\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("dev owner stream closed before ready");
      first += value;
    }
    const { connection } = JSON.parse(/^data: (.+)$/m.exec(first)![1]!) as HouseStreamEvents["ready"];
    for (const id of Object.keys(history) as AgentId[]) {
      const dm = { kind: "dm", agent_id: id } as const;
      const unread = id === "penelope" ? 2 : id === "myao" ? 1 : 0;
      let owner = false;
      for (const [i, line] of history[id].entries()) {
        if (!line.startsWith("+")) owner = !owner;
        const text = line.replace(/^\+/, "");
        const result = owner ? await api.say(dm, { text }, connection) : await house.agent(id).dm({ text });
        if (i === history[id].length - unread - 1) await api.read(dm, { through: result.id });
      }
    }
    await api.changeResidence("myao", "leave");
    await api.changeResidence("natsumi", "leave");
    await api.changeResidence("natsumi", "stop");
    await house.advance(0);
  } finally {
    await reader.cancel();
  }
}
