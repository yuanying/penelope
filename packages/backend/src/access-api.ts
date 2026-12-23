import type { IncomingMessage, ServerResponse } from "node:http";

import { ACCESS_ID, ACCESS_RESPONSE_BYTES } from "@penelope/contract/access";

import type { AccessRequests } from "./access.ts";
import { HttpError, jsonObject, readJson, requireJson, sendJson } from "./http.ts";

async function json(request: IncomingMessage, limit: number, error: string) {
  try {
    return jsonObject(await readJson(request, limit), error);
  } catch (cause) {
    if (cause instanceof HttpError && cause.status === 400) throw new HttpError(400, error);
    throw cause;
  }
}

// Each socket has its own route table. In particular there is no response
// route on the sandbox socket, regardless of the token or agent name.
export async function sandboxAccess(
  access: AccessRequests | undefined, url: URL, request: IncomingMessage, response: ServerResponse, maxBytes: number,
): Promise<void> {
  const match = /^\/v1\/access\/requests(?:\/([^/]+)(\/withdraw)?)?$/.exec(url.pathname);
  if (!match) throw new HttpError(404, "no such path");
  if (!access) throw new HttpError(503, "not-enabled");
  const [, id, withdraw] = match;
  if (id && !ACCESS_ID.test(id)) throw new HttpError(400, "invalid-request");
  if (request.method === "GET" && !withdraw) {
    if (url.searchParams.get("agent") !== "main") throw new HttpError(400, "invalid-request");
    return sendJson(response, 200, id ? access.get(id) : access.list());
  }
  if (request.method !== "POST" || (id && !withdraw)) throw new HttpError(405, "not this method");
  const body = await json(request, maxBytes, "invalid-request");
  if (!id) return sendJson(response, 201, access.create(body));
  if (body.agent !== "main" || Object.keys(body).length !== 1) throw new HttpError(400, "invalid-request");
  sendJson(response, 200, access.withdraw(id));
}

export async function consoleAccess(
  access: AccessRequests | undefined, pathname: string, request: IncomingMessage, response: ServerResponse,
): Promise<void> {
  const match = /^\/v1\/console\/access\/requests(?:\/([^/]+)(\/response)?)?$/.exec(pathname);
  if (!match) throw new HttpError(404, "no such path");
  if (!access) throw new HttpError(503, "not-enabled");
  const [, id, respond] = match;
  if (respond && id) {
    if (request.method !== "POST") throw new HttpError(405, "only POST");
    requireJson(request, "invalid-response");
    const body = await json(request, ACCESS_RESPONSE_BYTES, "invalid-response");
    return sendJson(response, 200, access.respond(id, body));
  }
  if (request.method !== "GET") throw new HttpError(405, "only GET");
  if (id && !ACCESS_ID.test(id)) throw new HttpError(400, "invalid-request");
  sendJson(response, 200, id ? access.get(id) : access.list());
}
