import type { HouseWidgetInput } from "@penelope/contract";

import type { FakeHouse } from "./house.ts";

export const laundry: HouseWidgetInput = {
  title: "明朝の洗濯",
  components: [
    { id: "root", component: "Column", children: ["note", "foot"] },
    { id: "note", component: "Text", text: "朝 7 時にシーツを干します。反対側を持ってくれる人、いる？" },
    { id: "foot", component: "Row", justify: "spaceBetween", align: "center", children: ["state", "help"] },
    { id: "state", component: "Badge", tone: "neutral", text: { "@path": "/state" } },
    { id: "help", component: "Button", child: "label", action: { event: { name: "help" } } },
    { id: "label", component: "Text", text: "手伝う" },
  ],
  data: { state: "募集中" },
  actions: { help: { kind: "patch", ops: [{ op: "set", path: "/state", value: { $: "actor" } }] } },
};

export const board: HouseWidgetInput = {
  title: "伝言板",
  components: [
    { id: "root", component: "Column", children: ["notes", "message", "topic", "day", "reply", "post", "tell"] },
    { id: "notes", component: "List", children: { path: "/notes", componentId: "note" } },
    { id: "note", component: "Card", child: "text" },
    { id: "text", component: "Text", text: { "@call": "formatString", args: { value: "${from}　${text}" } } },
    { id: "message", component: "TextField", label: "伝言", required: true, variant: "longText" },
    { id: "topic", component: "ChoicePicker", label: "用件", options: [
      { label: "相談", value: "question" }, { label: "お願い", value: "request" },
    ] },
    { id: "day", component: "DateTimeInput", label: "希望日", enableDate: true, enableTime: false },
    { id: "reply", component: "CheckBox", label: "返事がほしい" },
    { id: "post", component: "Button", child: "postLabel", action: { event: { name: "post" } } },
    { id: "postLabel", component: "Text", text: "書き込む" },
    { id: "tell", component: "Button", child: "tellLabel", action: { event: { name: "tell" } } },
    { id: "tellLabel", component: "Text", text: "作者に送る" },
  ],
  actions: {
    post: { kind: "patch", inputs: ["message"], ops: [{ op: "append", path: "/notes", value: {
      id: { $: "newId" }, from: { $: "actor" }, text: { $: "input", id: "message" },
    } }] },
    tell: { kind: "notify", inputs: ["message", "topic", "day", "reply"] },
  },
  data: { notes: [] },
};

export async function seedWidgets(house: FakeHouse, count: number) {
  const penelope = house.agent("penelope");
  const aki = house.agent("aki");
  await house.agent("natsumi").putWidget("natsumi-room", "morning", {
    title: "明朝の予定",
    images: {
      sunrise: "UklGRmQBAABXRUJQVlA4TFcBAAAvA8EWAB8gECCClEsS4ElMQ4Qz/dO4qWnbgCGRv9wnzvmPdrsBCuBm2xtFMg8PsSP6mA6ghLnUD6UQ+vn3KmGoZyLiubSHkW1p790gov8T4P7ur6ky1hORsT0RNbaIiFpT/RsytY5UlvaRxhJF24+sj9Gnbr1QfZ5W5i7sFYUcEzNzrWZEhpnfdloGZLhw3Kf0Cy4VaRMLaxUhbWaxhhFJnNjJXKyVDUiZOLkuhpSZM8r2kUYUUjhrJ1pHKskI2cSZvaSPOOEA2czZa4F700og44KdZE9EjSCIJi7qBT0RueURkgsXrpfcmqqlAVIuLxBDV5cjKGOfNkIbJw3Q16XAAHtZMMG1JMAGC0ZY8QsDzHAdgyGOBFOdc26EKfZugDF2MHeX66bnCQWVHFD2qAHlb6XuFAAo8gStx2wHaD7lgfZb2p06AAlPsHkSHGD3FoNtZr4z9k8rAA==",
    },
    components: [
      { id: "root", component: "Column", children: ["sky", "note", "ask"] },
      { id: "sky", component: "Image", asset: "sunrise", alt: "丘に昇る朝日" },
      { id: "note", component: "Text", text: "6 時半に起きる。" },
      { id: "ask", component: "Button", child: "label", action: { event: { name: "ask" } } },
      { id: "label", component: "Text", text: "朝の予定を聞く" },
    ],
    actions: { ask: { kind: "notify" } },
  });
  if (count < 2) return;
  await penelope.putWidget("living", "shelves", {
    title: "本棚の整理",
    components: [
      { id: "root", component: "Column", children: ["header", "progress", "note"] },
      { id: "header", component: "Row", justify: "spaceBetween", children: ["state", "books"] },
      { id: "state", component: "Badge", tone: "info", text: "分類中" },
      { id: "books", component: "Text", text: { "@call": "formatString", args: { value: "${/books} / 32 冊" } } },
      { id: "progress", component: "Progress", value: { "@path": "/progress" } },
      { id: "note", component: "Text", variant: "caption", text: "残りは窓辺の棚の旅行記です。" },
    ],
    data: { books: 24, progress: 75 },
  });
  if (count < 3) return;
  await aki.putWidget("living", "tea", {
    title: "今夜のお茶",
    components: [
      { id: "root", component: "Column", children: ["note", "ask"] },
      { id: "note", component: "Text", text: "ほうじ茶を多めにいれたよ。こたつの横の赤いポットに入ってます。" },
      { id: "ask", component: "Button", child: "label", action: { event: { name: "refill", context: { tea: "ほうじ茶" } } } },
      { id: "label", component: "Text", text: "おかわりを頼む" },
    ],
    actions: { refill: { kind: "notify" } },
  });
  if (count < 4) return;
  await penelope.putWidget("living", "shopping", {
    title: "週末の買い物",
    components: [
      { id: "root", component: "List", children: { path: "/items", componentId: "item" } },
      { id: "item", component: "Row", children: ["name", "quantity"], justify: "spaceBetween" },
      { id: "name", component: "Text", text: { "@path": "name" } },
      { id: "quantity", component: "Text", text: { "@path": "quantity" } },
    ],
    data: { items: [{ name: "食パン", quantity: "1 斤" }, { name: "りんご", quantity: "4 個" }, { name: "シナモン", quantity: "1 瓶" }] },
  });
  if (count < 5) return;
  await penelope.putWidget("living", "board", board);
  const notes = [
    ["garden", "鉢植えの記録", "ローズマリーの水やりは木曜日。"],
    ["stars", "今月の星空", "南の窓からオリオン座が見えます。"],
    ["key", "合鍵の置き場所", "玄関の小皿の上に戻してください。"],
  ] as const;
  for (const [name, title, text] of notes.slice(0, count - 5)) {
    await aki.putWidget("living", name, { title, components: [{ id: "root", component: "Text", text }] });
  }
}
