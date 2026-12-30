import http from "node:http";
import type { AddressInfo } from "node:net";

import { imageHeader } from "@penelope/avatar/image";
import { HOUSE_ERRORS, isUuid, HOUSE_STOCK_UPLOAD_MAX_BYTES, HOUSE_WARDROBE_CATALOG_MAX_BYTES, type HouseConversationRef } from "@penelope/contract";
import { ACCESS_APPROVALS_MAX_BYTES, isAccessApprovals } from "@penelope/contract/access";
import { CALLBACK_PATH } from "@penelope/github-oauth";
import { validateWidget, widgetGuide } from "@penelope/house-widgets";
import { readWidgetUpload } from "@penelope/house-widgets/images";
import { GatedAssertion, identify, TokenReview, type SenderCheck } from "@penelope/service-account-auth";

import { ApprovalDesk, ApprovalUnavailable } from "./approval-desk.ts";
import { ApnsClient, type ApnsSend } from "./apns.ts";
import type { HouseConfig } from "./config.ts";
import { Conflict, House, NotFound, RoomAccessDenied, type PersonCredential, type PersonEvent } from "./house.ts";
import { apnsRegistrationOf, BodyTooLarge, cameraShotOf, cameraViewOf, conversationViewOf, framingOf, InvalidInput, locationOf, messageOf,
  dmOf, pathReactionOf, personStatusChangeOf, pictureIdOf, reactionOf, readOf, replyOf, roomDescriptionOf, sampleBytesOf, sampleHashOf, speechOf, stockOrderIdOf, stockOrderOf, stockProgressOf, stockUploadOf,
  sleepTimeOf, stockWaitOf, syncOf, wakeTimeOf, wardrobeCatalogOf } from "./input.ts";
import { PeopleLogin } from "./login.ts";
import { handleMcp, MCP_VERSION, rpcError } from "./mcp.ts";
import { People } from "./people.ts";
import { Push } from "./push.ts";
import { StockError } from "./stock.ts";
import { serveWeb } from "./web.ts";
import { InvalidWidget } from "./widget-data.ts";
import { WidgetError } from "./widgets.ts";

const ROOM_ENTER = /^\/v1\/agent\/rooms\/([^/]+)\/enter$/;
const AGENT_IMAGE = /^\/v1\/agent\/images\/([^/]+)$/;
const AGENT_SAMPLE = /^\/v1\/agent\/wardrobe\/samples\/([^/]+)$/;
const STOCK_PICTURE = /^\/v1\/agent\/stock\/pictures\/([^/]+)$/;
const BODY_LIMIT = 32 * 1024;
const SPEECH_BODY_LIMIT = 54 * 1024 * 1024;
const SAMPLE_BODY_LIMIT = 1024 * 1024;

function agentWidgetRoute(method: string | undefined, path: string) {
  if (method === "GET" && path === "/v1/agent/widgets/catalog") return { kind: "catalog" } as const;
  if (method === "POST" && path === "/v1/agent/widgets/check") return { kind: "check" } as const;
  const match = /^\/v1\/agent\/rooms\/([^/]+)\/widgets(?:\/([^/]+)(\/data)?)?$/.exec(path);
  if (!match) return;
  const room = match[1]!, name = match[2];
  if (!name) return method === "GET" ? { kind: "list", room } as const : undefined;
  if (match[3]) return method === "POST" ? { kind: "patch", room, name } as const : undefined;
  if (method === "GET") return { kind: "read", room, name } as const;
  if (method === "PUT") return { kind: "put", room, name } as const;
  if (method === "DELETE") return { kind: "remove", room, name } as const;
}

class WrongMediaType extends Error {}
class Unauthorized extends Error {}

type Respond = (status: number, body?: unknown) => void;
type PersonRequest = {
  request: http.IncomingMessage;
  response: http.ServerResponse;
  params: readonly (string | undefined)[];
  query: URLSearchParams;
  send: Respond;
  json: (limit?: number) => Promise<unknown>;
};
type SignedInRequest<Credential extends PersonCredential = PersonCredential> = PersonRequest & {
  credential: Credential;
  person: PersonCredential["person"];
  connection: string | undefined;
  requireCredential: () => PersonCredential;
  noteUse: () => void;
  success: Respond;
};
type PersonAccess =
  | "person" // Either credential, no Origin check. For reads or handlers with their own checks, not cookie-authenticated writes.
  | "cookie" // Cookie only, no Origin check. For reading the device list in the browser.
  | "same-origin" // Either credential. Require a matching Origin for cookie-authenticated writes.
  | "cookie-origin" // Reject bearer credentials before checking Origin. For revoking a device from the browser.
  | "configured-origin" // Like same-origin, but reject cookies if no Origin is configured. For status updates.
  | "connection"; // Require the credential's stream connection instead of checking Origin. For room moves and speech.
type RoutePath = [method: string | readonly string[], pattern: string | RegExp];
type PublicRoute = [...RoutePath, access: "public", run: (input: PersonRequest) => void | Promise<void>];
type BearerRoute = [...RoutePath, access: "bearer", run: (input: SignedInRequest<Extract<PersonCredential, { kind: "bearer" }>>) => void | Promise<void>];
type PersonRoute = [...RoutePath, access: PersonAccess, run: (input: SignedInRequest) => void | Promise<void>];

type Options = { now?: () => number; log?: (line: string) => void; checks?: readonly SenderCheck[]; github?: typeof fetch; relay?: typeof fetch; apnsSend?: ApnsSend };

export async function startHouse(config: HouseConfig, { now = Date.now, log = console.error, checks = checksOf(config, now, log), github, relay = fetch, apnsSend }: Options = {}) {
  const house = new House(config, now(), log);
  const people = new People(house, now, log);
  const login = new PeopleLogin(config.auth.github, house, now, github);
  const origin = config.auth.github?.origin;
  const shutdown = new AbortController();
  const push = config.apns && origin?.startsWith("https://")
    ? new Push(house, people, origin, new ApnsClient(config.apns, now), log, apnsSend) : undefined;
  if (config.apns !== undefined && !push) {
    log("house: APNs disabled; check apns.team_id, apns.key_id, apns.key_file (P-256 PEM), apns.topic and the HTTPS public_url");
  }
  const notify = (owner: string) => people.publishApprovals(owner);
  const desk = new ApprovalDesk({ store: house.approvals, config: config.mcp, send: relay, now, log, notify, signal: shutdown.signal });
  const handlePerson = personHandler();
  const server = http.createServer({ headersTimeout: 15_000, requestTimeout: 120_000 }, (request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (error instanceof ApprovalUnavailable) return send(response, 503, { error: "approval-unavailable" });
      if (error instanceof Unauthorized) return send(response, 401, { error: HOUSE_ERRORS.unauthorized });
      if (error instanceof InvalidInput) return send(response, 400, { error: error.message });
      if (error instanceof RoomAccessDenied) return send(response, 403, { error: error.message });
      if (error instanceof Conflict) return send(response, 409, { error: error.message });
      if (error instanceof NotFound) return send(response, 404, { error: error.message });
      if (error instanceof InvalidWidget) return send(response, 400, { error: error.message, problems: error.problems });
      if (error instanceof WidgetError) return send(response, error.status, { error: error.message, rev: error.rev });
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
  desk.start();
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

    const room = method === "POST" ? ROOM_ENTER.exec(path)?.[1] : undefined;
    const mcp = path === "/v1/agent/mcp" ? config.mcp : undefined;
    if (mcp && request.headers.origin !== undefined) return send(response, 403, { error: "wrong-origin" });
    if (mcp && method !== "POST") {
      response.setHeader("allow", "POST");
      return send(response, 405, { error: "expected POST" });
    }
    const widget = agentWidgetRoute(method, path);
    const view = path === "/v1/agent/house" && method === "GET";
    const describe = path === "/v1/agent/rooms/description" && method === "POST";
    const leave = path === "/v1/agent/room" && method === "DELETE";
    const access = path === "/v1/agent/access-approvals" && method === "PUT";
    const sync = path === "/v1/agent/sync" && method === "POST";
    const reply = path === "/v1/agent/reply" && method === "POST";
    const dm = path === "/v1/agent/dm" && method === "POST";
    const residence = path === "/v1/agent/residence" && (method === "PUT" || method === "DELETE");
    const react = path === "/v1/agent/react" && method === "POST";
    const locate = path === "/v1/agent/locate" && method === "POST";
    const image = method === "GET" ? AGENT_IMAGE.exec(path) : null;
    const sample = method === "PUT" ? AGENT_SAMPLE.exec(path)?.[1] : undefined;
    const catalog = path === "/v1/agent/wardrobe/catalog" && method === "PUT";
    const stock = path === "/v1/agent/stock" && method === "GET";
    const progress = path === "/v1/agent/stock/progress" && method === "PUT";
    const stockPicture = method === "PUT" || method === "DELETE" ? STOCK_PICTURE.exec(path)?.[1] : undefined;
    if (!mcp && !view && !describe && !leave && !access && !sync && !reply && !dm && !residence && !react && !locate && !image && !sample && !catalog && !stock && !progress && !stockPicture && !room && !widget) {
      return send(response, 404, { error: HOUSE_ERRORS.notFound });
    }

    const identity = await identify(checks, request.headers);
    if (identity.kind === "unavailable") return send(response, 503, { error: "authentication is unavailable" });
    const agent = identity.kind === "subject" ? house.agent(identity.subject) : undefined;
    if (!agent) return send(response, 401, { error: HOUSE_ERRORS.unauthorized });

    if (mcp) {
      const version = request.headers["mcp-protocol-version"];
      if (version !== undefined && version !== MCP_VERSION) return send(response, 400, { error: "unsupported MCP version" });
      let message: unknown;
      try {
        message = await readJson(request);
      } catch (error) {
        if (error instanceof InvalidInput) return send(response, 200, rpcError(null, -32700, "Parse error"));
        throw error;
      }
      const answer = await handleMcp({
        config: mcp, send: relay, house, agent, log,
        onApproval(approval) {
          try {
            notify(approval.owner.subject);
          } finally {
            push?.approval(approval, now());
          }
        },
      }, message);
      return send(response, answer ? 200 : 202, answer);
    }
    if (access) {
      if (!agent.owner) throw new Conflict("owner-not-configured");
      const body = await readJson(request, ACCESS_APPROVALS_MAX_BYTES);
      if (!isAccessApprovals(body)) throw new InvalidInput("invalid access approvals");
      const at = now();
      const { changed, arrivals } = house.approvals.access.replace(agent, body.items, at);
      if (changed) notify(agent.owner.subject);
      for (const arrival of arrivals) push?.approval(arrival, at);
      return send(response, 204);
    }
    if (widget) {
      const { widgets } = house;
      if (widget.kind === "check" || widget.kind === "put") {
        const input = await readJson(request, 1536 * 1024);
        widgets.requireResident(agent);
        const upload = readWidgetUpload(input, imageHeader);
        if (widget.kind === "check") {
          return send(response, 200, { problems: upload.body ? validateWidget(upload.body, now()).problems : upload.problems });
        }
        if (!upload.body) throw new InvalidWidget(upload.problems);
        const { kind, rev } = widgets.put(agent, widget.room, widget.name, upload.body, upload.images, now());
        if (kind !== "unchanged") people.publishWidgets(widget.room);
        return send(response, kind === "created" ? 201 : 200, { rev });
      }
      const body = widget.kind === "patch" ? await readJson(request) : undefined;
      const at = now();
      widgets.requireResident(agent);
      switch (widget.kind) {
        case "catalog": return send(response, 200, widgetGuide);
        case "list": return send(response, 200, { widgets: widgets.list(agent, widget.room, at) });
        case "read": return send(response, 200, widgets.read(agent, widget.room, widget.name, at));
        case "remove":
          if (widgets.remove(agent, widget.room, widget.name, at)) people.publishWidgets(widget.room);
          return send(response, 204);
        case "patch": {
          const { kind, rev } = widgets.patch(agent, widget.room, widget.name, body, at);
          if (kind !== "unchanged") people.publishWidgets(widget.room);
          return send(response, 200, { rev });
        }
      }
    }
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
    if (residence) {
      people.publish(house.setResidence(agent, method === "PUT", now()));
      return send(response, 204);
    }
    if (reply || dm) {
      const body = await readJson(request, SPEECH_BODY_LIMIT);
      const { result, event } = dm ? house.dm(agent, dmOf(body), now()) : house.reply(agent, replyOf(body), now());
      publishSpeech(event);
      return send(response, 200, result);
    }
    if (react) {
      const { result, change } = house.react({ agent }, reactionOf(await readJson(request)), now());
      if (change) people.publishReaction(change);
      return send(response, 200, result);
    }
    if (describe) {
      const { room_id, description } = roomDescriptionOf(await readJson(request));
      if (house.changeDescription(room_id, { agent, description }, now())) people.publish();
      return send(response, 204);
    }
    if (leave) {
      people.publish(house.leave(agent, now()));
      return send(response, 204);
    }
    if (sync) {
      const { result, updates, departed } = house.sync(agent, syncOf(await readJson(request)), now());
      if (departed) log(`house: moved ${agent.actor.id} out after a paused sync`);
      people.publish(updates);
      return send(response, 200, result);
    }
    people.publish(house.enter(agent, room!, now()));
    return send(response, 200, { ...house.roomDescription(room!), occupants: house.visibleIn(room!, now()), widgets: house.widgets.list(agent, room!, now()) });
  }

  function personHandler() {
    const publicRoutes: PublicRoute[] = [
      ["GET", /^\/auth\/(github|app)\/start$/, "public", ({ request, response, send, params: [client], query }) => {
        const result = login.start(request, client === "app" ? query : undefined);
        if (result.kind === "refused") return send(result.status, { error: result.code });
        redirect(response, result.location, result.cookie);
      }],
      ["GET", CALLBACK_PATH, "public", async ({ request, response, send, query }) => {
        const result = await login.callback(request, query);
        if (result.kind === "refused") {
          log(`house: login refused: ${result.code}`);
          return send(result.status, { error: result.code });
        }
        if (result.kind === "app-redirect") {
          log(result.error === undefined ? "house: an app grant was issued" : `house: app login refused: ${result.error}`);
          return redirect(response, result.location);
        }
        log("house: a resident signed in");
        people.publish();
        redirect(response, "/", result.cookie);
      }],
      ["POST", "/auth/app/token", "public", async ({ json, send }) => {
        const unavailable = login.appUnavailable();
        if (unavailable) return send(unavailable.status, { error: unavailable.code });
        const result = login.exchange(await json());
        if (result.kind === "refused") return send(result.status, { error: result.code });
        send(200, result.body);
      }],
      ["POST", "/auth/logout", "public", ({ request, response, send }) => {
        const result = login.logout(request);
        if (result.kind === "refused") return send(result.status, { error: result.code });
        if (result.sessionId) people.revoke({ kind: "cookie", id: result.sessionId });
        response.setHeader("set-cookie", result.cookie);
        send(204);
      }],
    ];
    const bearerRoutes: BearerRoute[] = [
      ["DELETE", /^\/api\/app\/devices\/current$/, "bearer", ({ credential, person, send }) => {
        people.revokeDevice(person, credential.id);
        send(204);
      }],
      ["PUT", "/api/app/push", "bearer", async ({ credential, json, requireCredential, send, success }) => {
        let registration;
        try {
          registration = apnsRegistrationOf(await json());
        } catch (error) {
          if (!(error instanceof InvalidInput)) throw error;
          return send(400, { error: "invalid-apns-registration" });
        }
        requireCredential();
        house.devices.registerPush(credential.id, registration);
        success(204);
      }],
      ["DELETE", "/api/app/push", "bearer", ({ credential, success }) => {
        house.devices.unregisterPush(credential.id);
        success(204);
      }],
      ["PUT", "/api/app/location/sender", "bearer", ({ credential, success }) => {
        const sender = house.selectLocationSender(credential);
        people.publish();
        success(200, sender);
      }],
      ["DELETE", "/api/app/location/sender", "bearer", ({ credential, success }) => {
        house.unselectLocationSender(credential);
        people.publish();
        success(204);
      }],
      ["PUT", "/api/app/location", "bearer", async ({ credential, json, requireCredential, send, success }) => {
        let result;
        try {
          const body = await json();
          const received = now();
          requireCredential();
          result = house.storeLocation(credential, locationOf(body, received), received);
        } catch (error) {
          if (!(error instanceof InvalidInput)) throw error;
          return send(400, { error: "invalid-location" });
        }
        if ("error" in result) return send(409, result);
        if (result.kind === "stored") people.publish();
        success(200, result);
      }],
    ];
    const signedInRoutes: PersonRoute[] = [
      ["GET", "/api/house", "person", ({ credential, success }) => success(200, people.view(credential))],
      ["GET", "/api/stream", "person", ({ credential, request, response, send, noteUse }) => {
        if (request.headers.accept !== "text/event-stream") return send(406, { error: "expected text/event-stream" });
        const site = request.headers["sec-fetch-site"];
        if (credential.kind === "cookie" && ((site && site !== "same-origin" && site !== "none") ||
          (request.headers.origin && request.headers.origin !== config.auth.github?.origin))) {
          return send(403, { error: "wrong-origin" });
        }
        people.connect(credential, response);
        noteUse();
      }],
      ["PUT", "/api/stream/view", "same-origin", async ({ credential, connection, json, success }) => {
        people.setForeground(credential, connection, conversationViewOf(await json()));
        success(204);
      }],

      ["GET", "/api/approvals", "person", ({ person, success }) => success(200, house.approvals.list(person, house.isOwner(person), now()))],
      ["GET", /^\/api\/approvals\/([^/]+)$/, "person", async ({ person, params: [id], requireCredential, success }) => {
        if (id?.startsWith("access.")) {
          const copy = house.approvals.access.get(person, id, now());
          if (!copy) throw new NotFound(HOUSE_ERRORS.notFound);
          return success(200, copy);
        }
        const detail = await desk.get(person, id!);
        requireCredential();
        success(200, detail);
      }],
      ["POST", /^\/api\/approvals\/([^/]+)\/answer$/, "configured-origin", async ({ params: [id], json, requireCredential, success }) => {
        if (!isUuid(id)) throw new NotFound(HOUSE_ERRORS.notFound);
        const body = await json();
        const { person } = requireCredential();
        success(202, await desk.answer(person, id, body));
      }],
      ["GET", "/api/app/devices", "cookie", ({ person, send }) => send(200, house.appDevices(person))],
      ["DELETE", /^\/api\/app\/devices\/([^/]+)$/, "cookie-origin", ({ person, params: [id], send }) => {
        people.revokeDevice(person, id!);
        send(204);
      }],
      ["GET", "/api/location/reads", "person", ({ person, success }) => success(200, house.locationReads(person, now()))],
      [["PUT", "DELETE"], /^\/api\/outing\/companions\/([^/]+)$/, "same-origin", ({ request, person, params: [id], success }) => {
        people.publish(house.setCompanion(person, id!, request.method === "PUT", now()));
        success(204);
      }],
      ["PUT", /^\/api\/me\/status\/(sleep|note)$/, "configured-origin", async ({ params: [field], json, requireCredential, success }) => {
        const body = await json();
        const { person } = requireCredential();
        const at = now();
        const { status, changed } = house.changePersonStatus(person, personStatusChangeOf(field === "sleep" ? "sleep" : "note", body, at), at);
        if (changed) people.publish();
        success(200, status);
      }],
      ["POST", /^\/api\/agents\/([^/]+)\/rooms\/([^/]+)\/enter$/, "same-origin", ({ person, params: [id, room], success }) => {
        people.publish(house.enter(house.ownedAgent(person, id!), room!, now(), person));
        success(204);
      }],
      [["PUT", "DELETE"], /^\/api\/agents\/([^/]+)\/residence$/, "same-origin", ({ request, person, params: [id], success }) => {
        people.publish(house.setResidence(house.ownedAgent(person, id!), request.method === "PUT", now(), person));
        success(204);
      }],
      [["PUT", "DELETE"], /^\/api\/agents\/([^/]+)\/pause$/, "same-origin", ({ request, person, params: [id], success }) => {
        success(202, house.requestPause(person, id!, request.method === "PUT", now()));
      }],
      ["POST", /^\/api\/agents\/([^/]+)\/sleep$/, "same-origin", async ({ person, params: [id], json, requireCredential, success }) => {
        try {
          const body = await json();
          requireCredential();
          const at = now();
          success(202, house.requestSleep(person, id!, sleepTimeOf(body, at), at));
        } catch (error) {
          if (!(error instanceof InvalidInput)) throw error;
          throw new InvalidInput(HOUSE_ERRORS.invalidSleep);
        }
      }],
      ["POST", /^\/api\/agents\/([^/]+)\/wake$/, "same-origin", async ({ person, params: [id], json, requireCredential, success }) => {
        const wakeMs = wakeTimeOf(await json());
        requireCredential();
        success(202, house.requestWake(person, id!, wakeMs, now()));
      }],

      ["GET", /^\/api\/(?:(rooms|dms)\/([^/]+)|outing)\/history$/, "person", ({ person, params: [scope, id], query, success }) => {
        const before = query.get("before");
        if (scope === "rooms") return success(200, house.history(person, id!, before));
        if (scope === "dms") return success(200, house.directHistory(person, id!, before, now()));
        success(200, house.outingHistory(person, before));
      }],
      [["PUT", "DELETE"], /^\/api\/(?:(rooms|dms)\/([^/]+)|outing)\/messages\/([^/]+)\/reactions\/([^/]+)$/, "same-origin",
        ({ request, person, params: [scope, scopeId, id, emoji], success }) => {
          const conversation = conversationOf(scope, scopeId);
          const { change } = house.react({ person, conversation }, pathReactionOf(id!, emoji!, request.method === "DELETE"), now());
          if (change) people.publishReaction(change);
          success(204);
        }],
      ["POST", /^\/api\/(?:(rooms|dms)\/([^/]+)|outing)\/read$/, "same-origin",
        async ({ person, params: [scope, id], json, requireCredential, success }) => {
          const { through } = readOf(await json());
          requireCredential();
          const before = house.unreadOf(person).badge;
          if (house.readThrough(person, conversationOf(scope, id), through)) {
            people.publish();
            if (house.unreadOf(person).badge !== before) push?.badge(person);
          }
          success(204);
        }],
      ["GET", /^\/api\/widget-images\/([^/]+)$/, "person", ({ params: [id], response, noteUse }) => {
        const image = house.widgets.image(id!, now());
        noteUse();
        sendImage(response, image);
      }],
      ["GET", /^\/api\/rooms\/([^/]+)\/widgets$/, "person", ({ person, params: [room], success }) => {
        success(200, { widgets: house.widgets.forPerson(person, room!, now()) });
      }],
      ["POST", /^\/api\/rooms\/([^/]+)\/widgets\/([^/]+)\/actions$/, "connection",
        async ({ person, credential, connection, params: [room, name], json, success }) => {
          const body = await json();
          people.requireConnection(credential, connection);
          const { kind, rev } = house.widgets.press(person, room!, name!, body, now());
          if (kind === "updated") people.publishWidgets(room!);
          success(200, { rev });
        }],
      ["POST", /^\/api\/rooms\/([^/]+)\/widgets\/([^/]+)\/seen$/, "configured-origin",
        async ({ person, connection, requireCredential, params: [room, name], json, success }) => {
          const body = await json();
          people.requireConnection(requireCredential(), connection);
          if (house.widgets.seen(person, room!, name!, body, now())) people.publishWidgets(room!, { person, connection });
          success(204);
        }],
      ["PUT", /^\/api\/rooms\/([^/]+)\/widget-order$/, "configured-origin",
        async ({ person, connection, requireCredential, params: [room], json, success }) => {
          const body = await json();
          people.requireConnection(requireCredential(), connection);
          if (house.widgets.order(person, room!, body, now())) people.publishWidgets(room!, { person, connection });
          success(204);
        }],
      ["DELETE", /^\/api\/rooms\/([^/]+)\/widgets\/([^/]+)$/, "configured-origin", ({ person, params: [room, name], query, success }) => {
        house.widgets.removeByOwner(person, room!, name!, query.get("id"), now());
        people.publishWidgets(room!);
        success(204);
      }],
      ["DELETE", /^\/api\/rooms\/([^/]+)\/description$/, "configured-origin", ({ person, params: [room], success }) => {
        if (house.changeDescription(room!, { person }, now())) people.publish();
        success(204);
      }],
      ["DELETE", "/api/room", "connection", ({ person, success }) => {
        people.publish(house.leave(person, now()));
        success(204);
      }],
      ["POST", /^\/api\/rooms\/([^/]+)\/enter$/, "connection", ({ credential, person, params: [room], success }) => {
        people.publish(house.enter(person, room!, now()));
        success(200, people.view(credential));
      }],
      ["POST", /^\/api\/(?:(rooms|dms)\/([^/]+)|outing)\/say$/, "connection",
        async ({ person, credential, connection, params: [scope, id], json, success }) => {
          const body = await json(SPEECH_BODY_LIMIT);
          people.requireConnection(credential, connection);
          if (scope === "dms") {
            const event = house.sayDirect(person, id!, messageOf(body), now());
            people.publish([event]);
            return success(200, { id: event.id, not_delivered: [] });
          }
          const speech = speechOf(body);
          const { result, event } = scope === "rooms" ? house.say(person, id!, speech, now()) : house.sayOuting(person, speech, now());
          publishSpeech(event);
          success(200, result);
        }],

      ["GET", /^\/api\/agents\/([^/]+)\/samples\/([a-f0-9]{64})$/, "person", ({ person, params: [agent, hash], response, noteUse }) => {
        const copy = house.personSample(person, agent!, hash!, now());
        noteUse();
        sendImage(response, copy);
      }],
      ["GET", /^\/api\/images\/([^/]+)$/, "person", ({ credential, person, params: [image], response, noteUse }) => {
        const copy = house.personImage(person, image!);
        noteUse();
        sendImage(response, copy, credential.kind === "cookie" ? "browser" : undefined);
      }],

      ["GET", /^\/api\/agents\/([^/]+)\/stock$/, "person", ({ person, params: [id], success }) =>
        success(200, house.ownerStock(house.ownedAgent(person, id!), now()))],
      ["POST", /^\/api\/agents\/([^/]+)\/stock\/orders$/, "same-origin", async ({ person, params: [id], json, requireCredential, success }) => {
        const agent = house.ownedAgent(person, id!);
        const body = await json();
        requireCredential();
        success(201, house.createStockOrder(agent, stockOrderOf(body), now()));
      }],
      ["DELETE", /^\/api\/agents\/([^/]+)\/stock\/orders\/([^/]+)$/, "same-origin", ({ person, params: [id, order], success }) => {
        const agent = house.ownedAgent(person, id!);
        house.cancelStockOrder(agent, stockOrderIdOf(order));
        success(204);
      }],

      ["GET", /^\/api\/camera\/images\/([^/]+)$/, "person", ({ person, params: [id], response, noteUse }) => {
        const copy = house.cameraImage(person, id!);
        noteUse();
        sendImage(response, copy);
      }],
      ["PUT", "/api/camera/view", "same-origin", async ({ credential, connection, json, requireCredential, success }) => {
        const body = cameraViewOf(await json());
        requireCredential();
        const materials = people.setCamera(credential, connection, body);
        return materials ? success(200, materials) : success(204);
      }],
      ["POST", "/api/camera/shots", "same-origin", async ({ person, json, requireCredential, success }) => {
        const shot = cameraShotOf(await json());
        requireCredential();
        house.cameraShot(person, shot, now());
        people.publish();
        success(204);
      }],
      ["DELETE", /^\/api\/camera\/pictures\/([^/]+)$/, "same-origin", ({ person, params: [id], query, success }) => {
        house.discardPicture(person, pictureIdOf(id), framingOf(query), now());
        people.publish();
        success(204);
      }],
      ["POST", /^\/api\/camera\/agents\/([^/]+)\/retry$/, "same-origin", ({ person, params: [id], success }) => {
        house.retryPictures(person, id!);
        people.publish();
        success(204);
      }],
    ];

    const routes = [...publicRoutes, ...bearerRoutes, ...signedInRoutes];
    return async function handlePerson(request: http.IncomingMessage, response: http.ServerResponse, path: string, query: URLSearchParams): Promise<void> {
      if (path.startsWith("/auth/")) response.setHeader("referrer-policy", "no-referrer");
      for (const [methods, pattern, access, run] of routes) {
        if (typeof methods === "string" ? methods !== request.method : !methods.some(method => method === request.method)) continue;
        const params = typeof pattern === "string" ? (pattern === path ? [] : undefined) : pattern.exec(path)?.slice(1);
        if (!params) continue;
        const respond = (status: number, body?: unknown) => send(response, status, body);
        const input: PersonRequest = { request, response, params, query, send: respond, json: limit => readJson(request, limit) };
        if (access === "public") return run(input);

        const requireCredential = () => {
          const credential = login.credential(request);
          if (!credential) throw new Unauthorized();
          return credential;
        };
        const credential = requireCredential();
        const bearer = credential.kind === "bearer";
        if ((access === "cookie" || access === "cookie-origin") && bearer) return respond(403, { error: "wrong-credential" });
        if (!bearer && (access === "same-origin" || access === "configured-origin" || access === "cookie-origin") &&
          ((access === "configured-origin" && !origin) || request.headers.origin !== config.auth.github?.origin)) {
          return respond(403, { error: "wrong-origin" });
        }
        const header = request.headers["x-house-connection"];
        const connection = typeof header === "string" ? header : undefined;
        if (access === "connection") people.requireConnection(credential, connection);
        const noteUse = () => {
          if (bearer) house.devices.noteDeviceUse(credential.id, now());
        };
        const success = (status: number, body?: unknown) => {
          noteUse();
          respond(status, body);
        };
        const signedIn = { ...input, person: credential.person, connection, requireCredential, noteUse, success };
        if (access === "bearer") {
          if (!bearer) return respond(403, { error: "wrong-credential" });
          return run({ ...signedIn, credential });
        }
        return run({ ...signedIn, credential });
      }
      send(response, 404, { error: HOUSE_ERRORS.notFound });
    };
  }
}

function conversationOf(scope: string | undefined, id: string | undefined): HouseConversationRef {
  if (scope === "rooms") return { kind: "room", room_id: id! };
  if (scope === "dms") return { kind: "dm", agent_id: id! };
  return { kind: "outing" };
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
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown;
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
