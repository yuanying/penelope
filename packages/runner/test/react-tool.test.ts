import assert from "node:assert/strict";
import { test } from "node:test";

import type { HouseReactRequest, HouseReactResult } from "@penelope/contract";
import { Backend } from "@penelope/sandbox-client";

import { backendTools } from "../src/tools.ts";

const backend = new Backend({ url: "https://backend.example.com", token: "backend-token", agent: "main" });
const home = "/home/agent";
const house = { origin: new URL("https://house.example.com"), token: "house-token" };
const speech = { id: "da7ce5a8-b133-4622-9d03-58f74ca79149", emoji: "coffee" };

async function react(args: HouseReactRequest) {
  const tool = backendTools(backend, { home, house }).find(({ name }) => name === "react");
  assert.ok(tool, "no react tool");
  const result = await tool.execute("c-1", args as never, undefined, undefined, {} as never);
  return result.content.map((part) => part.type === "text" ? part.text : "").join("");
}

test("react is not offered without a house connection", () => {
  assert.ok(!backendTools(backend, { home }).some(({ name }) => name === "react"));
});

test("react sends a removal to the configured house as a JSON request", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json({ ...speech, added: false, changed: true } satisfies HouseReactResult);
  });
  await react({ ...speech, remove: true });
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request?.url, "https://house.example.com/v1/agent/react");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.equal(request.headers.get("authorization"), "Bearer house-token");
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.deepEqual(await request.json(), { ...speech, remove: true });
});

for (const { added, changed, message } of [
  { added: true, changed: true, message: `Added :coffee: to ${speech.id}.` },
  { added: false, changed: true, message: `Removed :coffee: from ${speech.id}.` },
  { added: true, changed: false, message: `:coffee: was already present on ${speech.id}.` },
  { added: false, changed: false, message: `:coffee: was already absent from ${speech.id}.` },
]) {
  test(`react reports the confirmed state: ${message}`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json({ ...speech, added, changed } satisfies HouseReactResult));
    assert.equal(await react(added ? speech : { ...speech, remove: true }), message);
  });
}

test("react cannot confirm a 200 response that does not match the request", async (t) => {
  let result: HouseReactResult = { ...speech, added: false, changed: true };
  t.mock.method(globalThis, "fetch", async () => Response.json(result));
  for (const mismatch of [{ id: "b5203940-8730-4b6c-b684-0f8c8f3c8f96" }, { emoji: "tea" }, { added: true }]) {
    result = { ...speech, added: false, changed: true, ...mismatch };
    assert.equal(await react({ ...speech, remove: true }), "Could not confirm the reaction with the house.", JSON.stringify(mismatch));
  }
});

test("react reports a 404 as a refusal, not as an unconfirmed change", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "speech-not-found" }, { status: 404 }));
  await assert.rejects(react(speech), { message: "Reaction not applied (house HTTP 404): speech-not-found." });
});

test("react leaves a 502 unconfirmed without exposing the response body", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "upstream details" }, { status: 502 }));
  await assert.rejects(react(speech), { message: "Could not confirm the reaction (house HTTP 502)." });
});

test("react cannot confirm an interrupted response body and sends nothing else", async (t) => {
  const destinations: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    destinations.push(url.toString());
    return new Response(new ReadableStream({
      start(controller) { controller.error(new Error("connection lost")); },
    }));
  });
  assert.match(await react(speech), /^Could not confirm the reaction with the house\.$/);
  assert.deepEqual(destinations, ["https://house.example.com/v1/agent/react"]);
});
