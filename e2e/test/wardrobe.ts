import assert from "node:assert/strict";

import type { AgentStatus, HousePersonView, HouseRoomHistoryWithOutfit } from "@penelope/contract";

import { eventually, exec, fromOutside, outside } from "./support.ts";

export async function wardrobeRoundTrip(): Promise<void> {
  const house = "http://127.0.0.1:8080";
  const login = fromOutside("GET", `${house}/auth/github/start`);
  assert.equal(login.status, 302, login.text);
  const { code, state } = await outside.authorize(new URL(login.headers.location!).search);
  const callback = fromOutside("GET", `${house}/auth/github/callback?${new URLSearchParams({ code, state })}`, {
    cookie: login.headers["set-cookie"]!.split(";")[0]!,
  });
  assert.equal(callback.status, 302, callback.text);
  const session = { cookie: callback.headers["set-cookie"]!.split(";")[0]! };
  const profile = () => {
    const response = fromOutside("GET", `${house}/api/house`, session);
    assert.equal(response.status, 200, response.text);
    const view = JSON.parse(response.text) as HousePersonView;
    const resident = view.rooms.find(({ id }) => id === "living")?.occupants.find(({ id }) => id === "penelope");
    return resident?.kind === "agent" ? resident.outfit : undefined;
  };

  exec("sandbox", "house leave");
  assert.match(exec("sandbox", "house enter living").stdout, /Entered living/);
  const seenAtEntry = (await outside.seen()).length;
  await eventually("receivers to sync again after getting the living room outfit context", async () => {
    const syncs = (await outside.seen()).slice(seenAtEntry).filter(({ outfitContextRoom }) => outfitContextRoom === "living");
    return syncs.length >= 2 ? true : undefined;
  });
  assert.match(exec("sandbox", "wardrobe list").stdout, /^\* outfit-1 .*white mechanical body, white frills,/m);
  assert.match(exec("sandbox", "wardrobe pose list").stdout, /wave \(手を振る\)/);
  await eventually("seeded outfit on Penelope's profile", () => profile()?.id === "outfit-1" ? true : undefined);
  exec("sandbox", `wardrobe add --id raincoat --name 'Yellow raincoat' --prompt 'yellow raincoat,'`);
  assert.equal(exec("sandbox", "wardrobe wear raincoat").stdout.trim(), "Wearing raincoat (Yellow raincoat).");
  const status = JSON.parse(exec("sandbox", `curl -fsS -H "Authorization: Bearer $PENELOPE_BACKEND_TOKEN" "$PENELOPE_BACKEND_URL/v1/status?agent=main"`).stdout) as AgentStatus;
  const outfit = { id: "raincoat", name: "Yellow raincoat" };
  assert.deepEqual(status.outfit, outfit);
  const shown = await eventually("new outfit on Penelope's profile without a sample", () => {
    const current = profile();
    return current?.id === outfit.id ? current : undefined;
  });
  assert.deepEqual({ id: shown.id, name: shown.name, sample: shown.sample }, { ...outfit, sample: undefined });

  await eventually("confirmed outfit change in the room's history", () => {
    const response = fromOutside("GET", `${house}/api/rooms/living/history?events=outfit`, session);
    assert.equal(response.status, 200, response.text);
    const { events } = JSON.parse(response.text) as HouseRoomHistoryWithOutfit;
    const changes = events.flatMap((event) => event.kind === "outfit" && event.actor.id === "penelope" ? [event.outfit] : []);
    if (!changes.length) return undefined;
    assert.deepEqual(changes, [outfit]);
    return true;
  });
}
