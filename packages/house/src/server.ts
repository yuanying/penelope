import http from "node:http";
import type { AddressInfo } from "node:net";

import { HOUSE_AVATAR_PHOTO_HEADER, HOUSE_OWNER_WAKE_HEADER, HOUSE_PERSON_STATUS_HEADER, HOUSE_REACTIONS_HEADER, HOUSE_STOCK_UPLOAD_MAX_BYTES, HOUSE_WARDROBE_CATALOG_HEADER,
  type HouseReactionUpdate,
  HOUSE_WARDROBE_CATALOG_MAX_BYTES } from "@penelope/contract";
import { CALLBACK_PATH } from "@penelope/github-oauth";
import { GatedAssertion, identify, TokenReview, type SenderCheck } from "@penelope/service-account-auth";

import { ApnsClient, type ApnsSend } from "./apns.ts";
import type { HouseConfig } from "./config.ts";
import { Conflict, House, NotFound, type PersonEvent } from "./house.ts";
import { apnsRegistrationOf, BodyTooLarge, cameraShotOf, cameraViewOf, conversationViewOf, framingOf, InvalidInput, locationOf, messageOf,
  pathReactionOf, personStatusChangeOf, pictureIdOf, reactionOf, readOf, replyOf, sampleBytesOf, sampleHashOf, speechOf, stockOrderIdOf, stockOrderOf, stockProgressOf, stockUploadOf,
  stockWaitOf, syncOf, wakeTimeOf, wantsOutfit, wardrobeCatalogOf } from "./input.ts";
import { PeopleLogin } from "./login.ts";
import { People } from "./people.ts";
import { Push } from "./push.ts";
import { StockError } from "./stock.ts";
import { serveWeb } from "./web.ts";

const ROOM = /^\/v1\/agent\/rooms\/([^/]+)\/(enter|say)$/;
const PERSON_ROOM = /^\/api\/rooms\/([^/]+)\/(enter|say|history|read)$/;
const PERSON_DIRECT = /^\/api\/dms\/([^/]+)\/(say|history|read)$/;
const PERSON_OUTING = /^\/api\/outing\/(say|history|read)$/;
const PERSON_REACTION = /^\/api\/(?:(rooms|dms)\/([^/]+)|outing)\/messages\/([^/]+)\/reactions\/([^/]+)$/;
const OWNER_WAKE = /^\/api\/agents\/([^/]+)\/wake$/;
const OUTING_COMPANION = /^\/api\/outing\/companions\/([^/]+)$/;
const AGENT_IMAGE = /^\/v1\/agent\/images\/([^/]+)$/;
const PERSON_IMAGE = /^\/api\/images\/([^/]+)$/;
const AGENT_SAMPLE = /^\/v1\/agent\/wardrobe\/samples\/([^/]+)$/;
const PERSON_SAMPLE = /^\/api\/agents\/([^/]+)\/samples\/([a-f0-9]{64})$/;
const OWNER_STOCK = /^\/api\/agents\/([^/]+)\/stock(\/orders(?:\/([^/]+))?)?$/;
const DEVICE_PATH = /^\/api\/app\/devices\/([^/]+)$/;
const STOCK_PICTURE = /^\/v1\/agent\/stock\/pictures\/([^/]+)$/;
const CAMERA_PICTURE = /^\/api\/camera\/pictures\/([^/]+)$/;
const CAMERA_IMAGE = /^\/api\/camera\/images\/([^/]+)$/;
const CAMERA_RETRY = /^\/api\/camera\/agents\/([^/]+)\/retry$/;
const BODY_LIMIT = 32 * 1024;
const SPEECH_BODY_LIMIT = 54 * 1024 * 1024;
const SAMPLE_BODY_LIMIT = 1024 * 1024;

class WrongMediaType extends Error {}

type Options = { now?: () => number; log?: (line: string) => void; checks?: readonly SenderCheck[]; github?: typeof fetch; apnsSend?: ApnsSend };

export async function startHouse(config: HouseConfig, { now = Date.now, log = console.error, checks = checksOf(config, now, log), github, apnsSend }: Options = {}) {
  const house = new House(config, now());
  const people = new People(house, now, log);
  const login = new PeopleLogin(config.auth.github, house, now, github);
  const origin = config.auth.github?.origin;
  const shutdown = new AbortController();
  const push = config.apns && origin?.startsWith("https://")
    ? new Push(house, people, origin, new ApnsClient(config.apns, now), log, apnsSend) : undefined;
  if (config.apns !== undefined && !push) {
    log("house: APNs disabled; check apns.team_id, apns.key_id, apns.key_file (P-256 PEM), apns.topic and the HTTPS public_url");
  }
  const server = http.createServer({ headersTimeout: 15_000, requestTimeout: 120_000 }, (request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof InvalidInput) return send(response, 400, { error: error.message });
      if (error instanceof Conflict) return send(response, 409, { error: error.message });
      if (error instanceof NotFound) return send(response, 404, { error: error.message });
      if (error instanceof StockError) return send(response, error.status, { error: error.message });
      if (error instanceof WrongMediaType) return send(response, 415, { error: "expected application/json" });
      if (error instanceof BodyTooLarge) {
        response.setHeader("connection", "close");
        response.once("finish", () => request.destroy());
        return send(response, 413, { error: "request body is too large" });
      }
      log(`house: request failed: ${error instanceof Error ? error.message : String(error)}`);
      send(response, 500, { error: "house request failed" });
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.listen, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    push?.close();
    people.close();
    house.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  return {
    port: (server.address() as AddressInfo).port,
    close: () => closing ??= new Promise<void>((resolve, reject) => {
      shutdown.abort();
      push?.close();
      people.close();
      server.close((error) => {
        house.close();
        if (error) reject(error);
        else resolve();
      });
    }),
  };

  function publishSpeech(event: PersonEvent): void {
    people.publish([event]);
    push?.speech(event);
  }

  async function handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const raw = request.url ?? "";
    const path = raw.split("?", 1)[0]!;
    const method = request.method;
    if (path === "/healthz" && (method === "GET" || method === "HEAD")) return send(response, 200, { ok: true });
    if (path.startsWith("/api/") || path.startsWith("/auth/")) {
      const query = new URLSearchParams(raw.length > path.length ? raw.slice(path.length + 1) : "");
      return handlePerson(request, response, path, query);
    }
    if (!path.startsWith("/v1/") && (method === "GET" || method === "HEAD") && await serveWeb(config.webDir, path, request, response)) return;

    const room = ROOM.exec(path);
    const view = path === "/v1/agent/house" && method === "GET";
    const leave = path === "/v1/agent/room" && method === "DELETE";
    const sync = path === "/v1/agent/sync" && method === "POST";
    const reply = path === "/v1/agent/reply" && method === "POST";
    const react = path === "/v1/agent/react" && method === "POST";
    const locate = path === "/v1/agent/locate" && method === "POST";
    const image = method === "GET" ? AGENT_IMAGE.exec(path) : null;
    const sample = method === "PUT" ? AGENT_SAMPLE.exec(path)?.[1] : undefined;
    const catalog = path === "/v1/agent/wardrobe/catalog" && method === "PUT";
    const stock = path === "/v1/agent/stock" && method === "GET";
    const progress = path === "/v1/agent/stock/progress" && method === "PUT";
    const stockPicture = method === "PUT" || method === "DELETE" ? STOCK_PICTURE.exec(path)?.[1] : undefined;
    if (!view && !leave && !sync && !reply && !react && !locate && !image && !sample && !catalog && !stock && !progress && !stockPicture && !(room && method === "POST")) {
      return send(response, 404, { error: "not found" });
    }

    const identity = await identify(checks, request.headers);
    if (identity.kind === "unavailable") return send(response, 503, { error: "authentication is unavailable" });
    const agent = identity.kind === "subject" ? house.agent(identity.subject) : undefined;
    if (!agent) return send(response, 401, { error: "unauthorized" });

    if (view) return send(response, 200, house.view(agent, now()));
    if (locate) return send(response, 200, house.locate(agent, now()));
    if (image) return sendImage(response, house.agentImage(agent, image[1]!, now()));
    if (stock || progress || stockPicture) {
      if (!agent.owner) throw new Conflict("owner-not-configured");
      if (stock) {
        const { after, waitMs } = stockWaitOf(new URLSearchParams(raw.slice(path.length + 1)));
        if (after !== undefined && waitMs > 0 && !response.destroyed) {
          const cancel = new AbortController();
          const abort = () => cancel.abort();
          response.once("close", abort);
          try {
            await house.waitForStock(agent, after, waitMs, AbortSignal.any([cancel.signal, shutdown.signal]));
          } finally {
            response.off("close", abort);
          }
        }
        if (!response.destroyed) send(response, 200, house.agentStock(agent));
        return;
      }
      if (progress) {
        house.setStockProgress(agent, stockProgressOf(await readJson(request)), now());
        people.publish();
        return send(response, 204);
      }
      const id = pictureIdOf(stockPicture);
      if (method === "DELETE") {
        house.retirePicture(agent, id, now());
        people.publish();
        return send(response, 204);
      }
      const upload = stockUploadOf(await readJson(request, HOUSE_STOCK_UPLOAD_MAX_BYTES));
      try {
        return send(response, house.putPicture(agent, id, upload, now()));
      } finally {
        people.publish();
      }
    }
    if (catalog) {
      if (!agent.owner) throw new Conflict("owner-not-configured");
      house.putWardrobeCatalog(agent, wardrobeCatalogOf(await readJson(request, HOUSE_WARDROBE_CATALOG_MAX_BYTES)), now());
      return send(response, 204);
    }
    if (sample !== undefined) {
      house.putSample(agent, sampleHashOf(sample), sampleBytesOf(await readJson(request, SAMPLE_BODY_LIMIT)), now());
      people.publish();
      return send(response, 204);
    }
    if (reply) {
      const message = replyOf(await readJson(request, SPEECH_BODY_LIMIT));
      const { result, event } = house.reply(agent, message, now());
      publishSpeech(event);
      return send(response, 200, result);
    }
    if (react) {
      const { result, change } = house.react({ agent }, reactionOf(await readJson(request)), now());
      if (change) people.publishReaction(change);
      return send(response, 200, result);
    }
    if (leave) {
      people.publish(house.leave(agent, now()));
      return send(response, 204);
    }
    if (sync) {
      const update = syncOf(await readJson(request));
      const { result, updates } = house.sync(agent, update, now(), {
        wakeAdvertised: request.headers[HOUSE_OWNER_WAKE_HEADER] === "1",
        reactionsAdvertised: request.headers[HOUSE_REACTIONS_HEADER] === "1",
        personStatusAdvertised: request.headers[HOUSE_PERSON_STATUS_HEADER] === "1",
      });
      people.publish(updates);
      if (update.protocol === 3) {
        response.setHeader(HOUSE_AVATAR_PHOTO_HEADER, "1");
        response.setHeader(HOUSE_WARDROBE_CATALOG_HEADER, "1");
      }
      return send(response, 200, result);
    }
    const roomId = room![1]!;
    if (room![2] === "enter") {
      people.publish(house.enter(agent, roomId, now()));
      return send(response, 200, { occupants: house.visibleIn(roomId, now()) });
    }
    const speech = speechOf(await readJson(request), true);
    const { result, event } = house.say(agent, roomId, speech, now(), true);
    publishSpeech(event);
    return send(response, 200, result);
  }

  async function handlePerson(request: http.IncomingMessage, response: http.ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const method = request.method;
    if (path.startsWith("/auth/")) response.setHeader("referrer-policy", "no-referrer");
    if (method === "GET" && (path === "/auth/github/start" || path === "/auth/app/start")) {
      const result = login.start(request, path === "/auth/app/start" ? query : undefined);
      if (result.kind === "refused") return send(response, result.status, { error: result.code });
      return redirect(response, result.location, result.cookie);
    }
    if (method === "GET" && path === CALLBACK_PATH) {
      const result = await login.callback(request, query);
      if (result.kind === "refused") {
        log(`house: login refused: ${result.code}`);
        return send(response, result.status, { error: result.code });
      }
      if (result.kind === "app-redirect") {
        log(result.error === undefined ? "house: an app grant was issued" : `house: app login refused: ${result.error}`);
        return redirect(response, result.location);
      }
      log("house: a resident signed in");
      people.publish();
      return redirect(response, "/", result.cookie);
    }
    if (method === "POST" && path === "/auth/app/token") {
      const unavailable = login.appUnavailable();
      if (unavailable) return send(response, unavailable.status, { error: unavailable.code });
      const result = login.exchange(await readJson(request));
      if (result.kind === "refused") return send(response, result.status, { error: result.code });
      return send(response, 200, result.body);
    }

    if (method === "POST" && path === "/auth/logout") {
      const result = login.logout(request);
      if (result.kind === "refused") return send(response, result.status, { error: result.code });
      if (result.sessionId) people.revoke({ kind: "cookie", id: result.sessionId });
      response.setHeader("set-cookie", result.cookie);
      return send(response, 204);
    }

    const room = PERSON_ROOM.exec(path);
    const direct = PERSON_DIRECT.exec(path);
    const outing = PERSON_OUTING.exec(path)?.[1];
    const image = method === "GET" ? PERSON_IMAGE.exec(path) : null;
    const sample = method === "GET" ? PERSON_SAMPLE.exec(path) : null;
    const locationReads = method === "GET" && path === "/api/location/reads";
    const read = method === "GET" && (path === "/api/house" || path === "/api/stream" || locationReads || image || sample || room?.[2] === "history" || direct?.[2] === "history" || outing === "history");
    const leave = method === "DELETE" && path === "/api/room";
    const markRead = method === "POST" && ((room ?? direct)?.[2] === "read" || outing === "read");
    const post = method === "POST" && (room?.[2] === "enter" || room?.[2] === "say" || direct?.[2] === "say" || outing === "say");
    const listDevices = method === "GET" && path === "/api/app/devices";
    const deviceId = method === "DELETE" ? DEVICE_PATH.exec(path)?.[1] : undefined;
    const pushRegistration = path === "/api/app/push" && (method === "PUT" || method === "DELETE");
    const setLocationSender = path === "/api/app/location/sender" && (method === "PUT" || method === "DELETE");
    const uploadLocation = path === "/api/app/location" && method === "PUT";
    const companionId = method === "PUT" || method === "DELETE" ? OUTING_COMPANION.exec(path)?.[1] : undefined;
    const wakeId = method === "POST" ? OWNER_WAKE.exec(path)?.[1] : undefined;
    const statusField = method !== "PUT" ? undefined : path === "/api/me/status/sleep" ? "sleep" : path === "/api/me/status/note" ? "note" : undefined;
    const setForeground = path === "/api/stream/view" && method === "PUT";
    const react = method === "PUT" || method === "DELETE" ? PERSON_REACTION.exec(path) : null;
    const cameraView = path === "/api/camera/view" && method === "PUT";
    const cameraShot = path === "/api/camera/shots" && method === "POST";
    const discard = method === "DELETE" ? CAMERA_PICTURE.exec(path)?.[1] : undefined;
    const cameraImage = method === "GET" ? CAMERA_IMAGE.exec(path)?.[1] : undefined;
    const cameraRetry = method === "POST" ? CAMERA_RETRY.exec(path)?.[1] : undefined;
    const camera = cameraView || cameraShot || discard || cameraImage || cameraRetry;
    const stockPath = OWNER_STOCK.exec(path);
    const stock = stockPath && method === (stockPath[3] ? "DELETE" : stockPath[2] ? "POST" : "GET") ? stockPath : null;
    if (!read && !leave && !post && !markRead && !react && !listDevices && !deviceId && !pushRegistration && !setForeground && !setLocationSender && !uploadLocation && !companionId && !wakeId && !statusField && !camera && !stock) {
      return send(response, 404, { error: "not found" });
    }
    const credential = login.credential(request);
    if (!credential) return send(response, 401, { error: "unauthorized" });
    const { person } = credential;
    const bearer = credential.kind === "bearer";
    const sameOrigin = request.headers.origin === config.auth.github?.origin;
    if (listDevices || deviceId) {
      if (bearer !== (deviceId === "current")) return send(response, 403, { error: "wrong-credential" });
      if (listDevices) return send(response, 200, house.appDevices(person));
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      people.revokeDevice(person, bearer ? credential.id : deviceId!);
      return send(response, 204);
    }

    const noteUse = () => {
      if (bearer) house.noteDeviceUse(credential.id, now());
    };
    const success = (status: number, body?: unknown) => {
      noteUse();
      send(response, status, body);
    };
    if (pushRegistration) {
      if (!bearer) return send(response, 403, { error: "wrong-credential" });
      if (method === "DELETE") house.unregisterPush(credential.id);
      else {
        let registration;
        try {
          registration = apnsRegistrationOf(await readJson(request));
        } catch (error) {
          if (!(error instanceof InvalidInput)) throw error;
          return send(response, 400, { error: "invalid-apns-registration" });
        }
        if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
        house.registerPush(credential.id, registration);
      }
      return success(204);
    }
    if (setLocationSender || uploadLocation) {
      if (!bearer) return send(response, 403, { error: "wrong-credential" });
      if (setLocationSender) {
        if (method === "DELETE") {
          house.unselectLocationSender(credential);
          people.publish();
          return success(204);
        }
        const sender = house.selectLocationSender(credential);
        people.publish();
        return success(200, sender);
      }
      let result;
      try {
        const body = await readJson(request);
        const received = now();
        if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
        result = house.storeLocation(credential, locationOf(body, received), received);
      } catch (error) {
        if (!(error instanceof InvalidInput)) throw error;
        return send(response, 400, { error: "invalid-location" });
      }
      if ("error" in result) return send(response, 409, result);
      if (result.kind === "stored") people.publish();
      return success(200, result);
    }
    if (statusField) {
      if (!bearer && (!origin || !sameOrigin)) return send(response, 403, { error: "wrong-origin" });
      const body = await readJson(request);
      const current = login.credential(request);
      if (!current) return send(response, 401, { error: "unauthorized" });
      const at = now();
      const { status, changed } = house.changePersonStatus(current.person, personStatusChangeOf(statusField, body, at), at);
      if (changed) people.publish();
      return success(200, status);
    }
    if (wakeId) {
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      const wakeMs = wakeTimeOf(await readJson(request));
      if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
      return success(202, house.requestWake(person, wakeId, wakeMs, now()));
    }
    if (companionId) {
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      people.publish(house.setCompanion(person, companionId, method === "PUT", now()));
      return success(204);
    }
    if (locationReads) return success(200, house.locationReads(person, now()));
    if (path === "/api/house") return success(200, people.view(credential));
    if (path === "/api/stream") {
      if (request.headers.accept !== "text/event-stream") return send(response, 406, { error: "expected text/event-stream" });
      const site = request.headers["sec-fetch-site"];
      if (!bearer && ((site && site !== "same-origin" && site !== "none") || (request.headers.origin && !sameOrigin))) {
        return send(response, 403, { error: "wrong-origin" });
      }
      people.connect(credential, response, wantsOutfit(query));
      noteUse();
      return;
    }
    if (react) {
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      const [, scope, scopeId, id, emoji] = react;
      const conversation: HouseReactionUpdate["conversation"] = scope === "rooms" ? { kind: "room", room_id: scopeId! }
        : scope === "dms" ? { kind: "dm", agent_id: scopeId! } : { kind: "outing" };
      const { change } = house.react({ person, conversation }, pathReactionOf(id!, emoji!, method === "DELETE"), now());
      if (change) people.publishReaction(change);
      return success(204);
    }
    if (room?.[2] === "history") return success(200, house.history(person, room[1]!, query.get("before"), wantsOutfit(query)));
    if (direct?.[2] === "history") return success(200, house.directHistory(person, direct[1]!, query.get("before"), now(), wantsOutfit(query)));
    if (outing === "history") return success(200, house.outingHistory(person, query.get("before"), wantsOutfit(query)));
    if (sample) {
      const copy = house.personSample(person, sample[1]!, sample[2]!, now());
      noteUse();
      return sendImage(response, copy);
    }
    if (image) {
      const copy = house.personImage(person, image[1]!);
      noteUse();
      return sendImage(response, copy, bearer ? undefined : "browser");
    }
    if (markRead) {
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      const { through } = readOf(await readJson(request));
      if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
      const conversation = room ? { kind: "room" as const, room_id: room[1]! }
        : direct ? { kind: "dm" as const, agent_id: direct[1]! } : { kind: "outing" as const };
      const before = house.unreadOf(person).badge;
      if (house.readThrough(person, conversation, through)) {
        people.publish();
        if (house.unreadOf(person).badge !== before) push?.badge(person);
      }
      return success(204);
    }

    if (stock) {
      if (method !== "GET" && !bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      const agent = house.ownedAgent(person, stock[1]!);
      if (method === "GET") return success(200, house.ownerStock(agent, now()));
      if (method === "DELETE") {
        house.cancelStockOrder(agent, stockOrderIdOf(stock[3]));
        return success(204);
      }
      const body = await readJson(request);
      if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
      return success(201, house.createStockOrder(agent, stockOrderOf(body), now()));
    }

    const connection = request.headers["x-house-connection"];
    const id = typeof connection === "string" ? connection : undefined;
    if (camera) {
      if (cameraImage) {
        const copy = house.cameraImage(person, cameraImage);
        noteUse();
        return sendImage(response, copy);
      }
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      if (cameraView) {
        const body = cameraViewOf(await readJson(request));
        if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
        const materials = people.setCamera(credential, id, body);
        return materials ? success(200, materials) : success(204);
      }
      if (cameraShot) {
        const shot = cameraShotOf(await readJson(request));
        if (!login.credential(request)) return send(response, 401, { error: "unauthorized" });
        house.cameraShot(person, shot, now());
      } else if (discard) house.discardPicture(person, pictureIdOf(discard), framingOf(query), now());
      else house.retryPictures(person, cameraRetry!);
      people.publish();
      return success(204);
    }
    if (setForeground) {
      if (!bearer && !sameOrigin) return send(response, 403, { error: "wrong-origin" });
      const conversation = conversationViewOf(await readJson(request));
      people.setForeground(credential, id, conversation);
      return success(204);
    }
    people.requireConnection(credential, id);
    if (leave) {
      people.publish(house.leave(person, now()));
      return success(204);
    }
    if (room?.[2] === "enter") {
      people.publish(house.enter(person, room[1]!, now()));
      return success(200, people.view(credential));
    }
    const body = await readJson(request, SPEECH_BODY_LIMIT);
    people.requireConnection(credential, id);
    if (direct) {
      const event = house.sayDirect(person, direct[1]!, messageOf(body), now());
      people.publish([event]);
      return success(200, { id: event.id, not_delivered: [] });
    }
    const speech = speechOf(body);
    const { result, event } = outing === "say" ? house.sayOuting(person, speech, now()) : house.say(person, room![1]!, speech, now());
    publishSpeech(event);
    return success(200, result);
  }
}

function redirect(response: http.ServerResponse, location: string, cookie?: string): void {
  if (cookie) response.setHeader("set-cookie", cookie);
  response.writeHead(302, { location, "cache-control": "no-store" }).end();
}

function checksOf(config: HouseConfig, now: () => number, log: (line: string) => void): SenderCheck[] {
  const checks: SenderCheck[] = [];
  const { gated, tokenReview } = config.auth;
  if (config.agents.length === 0) return checks;
  if (gated) checks.push(new GatedAssertion({ ...gated, now, log: (line) => log(`house: ${line}`) }));
  if (tokenReview) checks.push(new TokenReview(tokenReview.kubernetes, tokenReview.audiences));
  return checks;
}

async function readJson(request: http.IncomingMessage, limit = BODY_LIMIT): Promise<unknown> {
  if (request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") throw new WrongMediaType();
  if (Number(request.headers["content-length"]) > limit) throw new BodyTooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new InvalidInput("expected valid JSON");
  }
}

function sendImage(response: http.ServerResponse, image: { mime_type: string; bytes: Uint8Array }, cache?: "browser"): void {
  const caching = cache === "browser" ? { "cache-control": "private, max-age=300, immutable", vary: "Cookie, Authorization" } : { "cache-control": "no-store" };
  // A PDF is downloaded, never shown on the house's origin, and could not run a script there if it were (ADR-0101).
  const download = image.mime_type.startsWith("image/") ? {} : { "content-disposition": "attachment", "content-security-policy": "sandbox" };
  response.writeHead(200, {
    ...caching, ...download, "content-type": image.mime_type, "content-length": image.bytes.byteLength,
    "x-content-type-options": "nosniff",
  }).end(image.bytes);
}

function send(response: http.ServerResponse, status: number, body?: unknown): void {
  response.setHeader("cache-control", "no-store");
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  const encoded = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(encoded) }).end(encoded);
}
