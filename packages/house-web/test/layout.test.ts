import assert from "node:assert/strict";
import { test } from "node:test";

import { layoutOf } from "../src/model/layout.ts";
import { FakeHouse, IVY, LEE } from "./fake-house.ts";

test("the phone stays on the floor when an outing is open but no conversation was selected", () => {
  const away = new FakeHouse().withLeeIn(undefined);
  const house = {
    ...away,
    rooms: away.rooms.map((room) => ({ ...room, occupants: room.occupants.filter(({ id }) => id !== IVY.id) })),
    away: [...away.away, IVY],
    location_sharing: { sender: null, outing: { location: null, companions: [IVY.id] } },
    outing_chat: { owner_id: LEE.id, open: true },
  };

  const layout = layoutOf({ house, route: { at: "plan" }, width: "phone", preferFolded: false });

  assert.equal(layout.primary, "plan");
});
