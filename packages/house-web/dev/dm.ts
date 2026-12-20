// Development front for the people API while the house still speaks protocol 4.
// Only the made-up DM scenes use it. The real house authenticates the browser.
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import type { HouseMessage, HousePersonDirectEvent, HousePersonView, HouseStreamEvents } from "@penelope/contract";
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

export function dmScenes(agents: readonly { id: string; name: string }[], origin: string) {
  const away = new Set<string>();
  const paused = new Set<string>();
  const deadline = new Map<string, number>();
  const streams = new Map<ServerResponse, HouseStreamEvents["ready"]>();
  const records = new Map<string, HousePersonDirectEvent[]>();
  const images = new Map<string, Buffer>();
  const read = new Map<string, number>();
  let seq = 0;
  let house: FakeHouse;
  function view(floor: HousePersonView) {
    const dms = { ...floor.unread.dms };
    const direct = floor.direct.map(({ agent_id: id, ...row }) => {
      dms[id] = records.get(id)?.filter(e => e.actor.kind === "agent" && e.seq > (read.get(id) ?? 0)).length ?? 0;
      const resident = !away.has(id);
      const status = house.statusOf(id as AgentId);
      const sleeping = status && status.sleep.state !== "awake";
      const agent = floor.away.find(one => one.kind === "agent" && one.id === id);
      return { ...row, agent_id: id, send: "ready", sleeping, resident, paused: paused.has(id), ...(!resident && { agent }) };
    });
    return { ...floor, direct, away: floor.away.filter(one => !away.has(one.id)), unread: { ...floor.unread, dms } };
  }
  function publish(event?: HousePersonDirectEvent) {
    for (const [response, { house: floor }] of streams) {
      if (event && floor.direct.some(row => row.agent_id === event.dm.agent_id)) {
        response.write(`event: dm\ndata: ${JSON.stringify(event)}\n\n`);
      }
      response.write(`event: house\ndata: ${JSON.stringify(view(floor))}\n\n`);
    }
  }
  function add(id: string, owner: boolean, message: HouseMessage, time = house.now()) {
    const agent = agents.find(agent => agent.id === id)!;
    const event: HousePersonDirectEvent = {
      id: "dm-" + ++seq, seq, occurred_at: new Date(time).toISOString(), kind: "speech",
      actor: owner ? { kind: "person", name: "Lee", id: "lee" } : { kind: "agent", ...agent },
      dm: { agent_id: id, owner_id: "lee" }, text: message.text, reactions: [], reaction_version: 0,
    };
    if (message.images) event.images = message.images.map(({ data, name }, i) => {
      const key = event.id + "-" + i;
      const bytes = Buffer.from(data, "base64");
      images.set(key, bytes);
      return { id: key, size: bytes.length, name, mime_type: name.endsWith(".pdf") ? "application/pdf" : "image/webp" };
    });
    records.set(id, [...(records.get(id) ?? []), event]);
    publish(event);
    return event;
  }
  const timers = new Set<NodeJS.Timeout>();
  const later = (fn: () => void) => {
    const timer = setTimeout(() => { timers.delete(timer); fn(); }, 1000);
    timers.add(timer);
  };
  return {
    close() { for (const timer of timers) clearTimeout(timer); },
    begin(id: string, dm: boolean) {
      const before = deadline.get(id);
      return () => before === deadline.get(id) && !paused.has(id) && (dm || !away.has(id));
    },
    answer(id: string, text: string) { if (!paused.has(id)) add(id, false, { text }); },
    stream(source: IncomingMessage, response: ServerResponse) {
      let pending = "";
      source.setEncoding("utf8").on("data", (chunk: string) => {
        const frames = (pending + chunk).split("\n\n");
        pending = frames.pop()!;
        for (const frame of frames) {
          const match = /^event: (house|ready)\ndata: (.*)$/.exec(frame);
          if (!match) { response.write(frame + "\n\n"); continue; }
          const ready = match[1] === "ready";
          const data = JSON.parse(match[2]!);
          const state = ready ? data : { ...streams.get(response), house: data };
          streams.set(response, state);
          const floor = view(state.house);
          response.write(`event: ${match[1]}\ndata: ${JSON.stringify(ready ? { ...state, house: floor } : floor)}\n\n`);
        }
      });
      response.on("close", () => streams.delete(response));
    },
    async handle(path: string, req: IncomingMessage, res: ServerResponse, inner: string, from?: string) {
      const operation = /^\/api\/(?:agents\/([^/]+)\/(residence|pause)|dms\/([^/]+)\/(say|read|history)|images\/(dm-[0-9-]+))$/.exec(path);
      if (!operation) return false;
      const [, agent, action, dm, verb, image] = operation;
      const id = (agent ?? dm)!;
      const send = (status: number, body?: unknown) => {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
        return true;
      };
      const cookie = req.headers.cookie ?? "";
      const answer = await fetch(inner + "/api/house", { headers: { cookie } });
      if (!answer.ok) return send(401);
      const floor = await answer.json() as HousePersonView;
      if (image && floor.direct.length && images.has(image)) {
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store" }).end(images.get(image));
        return true;
      }
      const contact = floor.direct.find(row => row.agent_id === id);
      if (!contact) return send(404);
      if (verb === "history" && req.method === "GET") return send(200, { events: records.get(id)?.toReversed() ?? [] });
      if (origin !== from) return send(403, { error: "wrong-origin" });
      if (verb === "read" && req.method === "POST") {
        const { through } = await json(req) as { through: string };
        const cursor = records.get(id)?.find(e => e.id === through);
        if (!cursor) return send(404);
        read.set(id, Math.max(cursor.seq, read.get(id) ?? 0));
        publish();
        return send(204);
      }
      if (verb === "say" && req.method === "POST") {
        if (![...streams.values()].some(s => s.connection === req.headers["x-house-connection"] && s.house.you.id === floor.you.id)) return send(409, { error: "connection-required" });
        if (paused.has(id)) return send(409, { error: "agent-paused" });
        const event = add(id, true, await json(req) as HouseMessage);
        const active = this.begin(id, true);
        if (!contact.sleeping) later(() => { if (active()) this.answer(id, "うん、聞いているよ。"); });
        return send(200, { id: event.id, not_delivered: [] });
      }
      if (req.method !== "DELETE" && req.method !== "PUT") return send(405);
      const put = req.method === "PUT";
      if (action === "residence" && !put) {
        if (contact.outing) await fetch(inner + "/api/outing/companions/" + id, { method: "DELETE", headers: { origin, cookie } });
        if (floor.rooms.some(room => room.occupants.some(one => one.id === id))) await house.agent(id as AgentId).leave();
        away.add(id);
      } else {
        if (!contact.connected) return send(409, { error: "pause-status-unavailable" });
        if (action === "pause") {
          if (put && !away.has(id)) return send(409, { error: "agent-resident" });
          if (put && house.statusOf(id as AgentId)?.sleep.state === "falling_asleep") return send(409, { error: "agent-falling-asleep" });
          const until = Date.now() + 4000;
          if (put) deadline.set(id, until);
          later(() => { if (put) paused.add(id); else paused.delete(id); publish(); });
          return send(202, { expires_at: new Date(until).toISOString() });
        }
        if (paused.has(id) || Date.now() < (deadline.get(id) ?? 0)) return send(409, { error: "agent-paused" });
        away.delete(id);
      }
      publish();
      return send(204);
    },
    async seed(fake: FakeHouse) {
      house = fake;
      await house.agent("sora").sync({ mood: null, sleepiness: 20, sleep: { state: "awake" } });
      await house.joinOuting("sayaka");
      await house.agent("sayaka").reply({ text: "もう少し海沿いを歩こうか。", expression: "happy" });
      for (const [id, lines] of Object.entries(history)) {
        const unread = id === "penelope" ? 2 : id === "myao" ? 1 : 0;
        let owner = false;
        for (const [i, text] of lines.entries()) {
          if (!text.startsWith("+")) owner = !owner;
          add(id, owner, { text: text.replace(/^\+/, "") }, house.now() - (lines.length - i) * 120_000);
        }
        read.set(id, seq - unread);
      }
      for (const id of ["myao", "natsumi"] as const) {
        await house.agent(id).leave();
        away.add(id);
      }
      paused.add("natsumi");
    },
  };
}
