import type { HouseWidgetInput } from "@penelope/contract";

import type { FakeHouse } from "./house.ts";

export const laundry: HouseWidgetInput = {
  title: "明朝の洗濯",
  components: [
    { id: "root", component: "Column", align: "start", children: ["note", "state"] },
    { id: "note", component: "Text", text: "朝 7 時にシーツを干します。反対側を持ってくれる人、いる？" },
    { id: "state", component: "Badge", tone: "neutral", text: "募集中" },
  ],
};

export async function seedWidgets(house: FakeHouse, count: number) {
  const penelope = house.agent("penelope");
  const aki = house.agent("aki");
  await house.agent("natsumi").putWidget("natsumi-room", "morning", {
    title: "明朝の予定", components: [{ id: "root", component: "Text", text: "6 時半に起きる。" }],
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
    title: "今夜のお茶", components: [{ id: "root", component: "Text", text: "ほうじ茶を多めにいれたよ。こたつの横の赤いポットに入ってます。" }],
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
  const notes = [
    ["photos", "家の写真を整理する", "玄関、居間、台所の写真を選んだら、日付順に並べてください。"],
    ["garden", "鉢植えの記録", "ローズマリーの水やりは木曜日。"],
    ["stars", "今月の星空", "南の窓からオリオン座が見えます。"],
    ["key", "合鍵の置き場所", "玄関の小皿の上に戻してください。"],
  ] as const;
  for (const [name, title, text] of notes.slice(0, count - 4)) {
    await aki.putWidget("living", name, { title, components: [{ id: "root", component: "Text", text }] });
  }
}
