import assert from "node:assert/strict";
import { it } from "node:test";

import { createApi, Unauthorized } from "../src/model/api.ts";

it("reports a 401 to the session owner even when the caller only handles a rejection", async () => {
  let needsLogin = false;
  const api = createApi(async () => new Response(null, { status: 401 }), {
    onUnauthorized: () => { needsLogin = true; },
  });
  await assert.rejects(api.recordResult("turn", "call"), Unauthorized);
  assert.equal(needsLogin, true);
});
