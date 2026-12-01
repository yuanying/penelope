import type { IncomingMessage, ServerResponse } from "node:http";

import type { HouseAppDevice, HouseLocationRead, HouseLocationSharing, HousePersonView, HousePlace, HouseStreamReady } from "@penelope/contract";

import type { AGENTS, AgentId } from "./house.ts";

const HOUR = 3_600_000;
const DEFAULT_PLACE = "鎌倉・長谷のあたり";
const ownerView = (view: HousePersonView) => view.you.id === "lee" && view.direct.length > 0;
const answer = (response: ServerResponse, status: number, body?: unknown) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
};

export function locationPreview({ inner, origin, now, agents, enterAgent }: {
  inner: string;
  origin: string;
  now: () => number;
  agents: typeof AGENTS;
  enterAgent: (agent: AgentId, room: string) => Promise<void>;
}) {
  const ago = (hours: number) => new Date(now() - hours * HOUR).toISOString();
  let devices: HouseAppDevice[] = [];
  let sender: HouseLocationSharing["sender"] = null;
  let location: HousePlace | null = null;
  let reads: HouseLocationRead[] = [];
  let unsupported = false;
  const companions = new Set<AgentId>();
  const streams = new Map<ServerResponse, HousePersonView>();
  const setPlace = (place: string) => { location = { place, measured_at: ago(0.2) }; };
  const seed = () => {
    devices = [
      { id: "lee-iphone-17", name: "Lee の iPhone 17", created_at: ago(60 * 24), last_used_at: ago(0.2) },
      { id: "lee-iphone-mini", name: "Lee の iPhone mini", created_at: ago(170 * 24), last_used_at: ago(70) },
    ];
    sender = { id: devices[0]!.id, name: devices[0]!.name };
    setPlace(DEFAULT_PLACE);
    reads = ([[0, 0.4], [1, 26], [0, 75], [4, 195], [1, 461]] as const).map(([i, hours]) => ({
      agent: { ...agents[i], kind: "agent" }, requested_at: ago(hours),
    }));
  };
  const withLocation = (view: HousePersonView): HousePersonView => {
    if (!ownerView(view)) return view;
    const away = view.away.some(({ kind, id }) => kind === "person" && id === view.you.id);
    const along = away ? [...companions].filter((id) => view.away.some((actor) => actor.kind === "agent" && actor.id === id)) : [];
    const current = location !== null && now() - Date.parse(location.measured_at) < 24 * HOUR ? location : null;
    return {
      ...view,
      location_sharing: { sender, outing: away ? { location: current, companions: along } : null },
      direct: view.direct.map((one) => along.some((id) => id === one.agent_id) ? { ...one, outing: true } : one),
    };
  };
  const tell = () => {
    for (const [response, view] of streams) response.write(`event: house\ndata: ${JSON.stringify(withLocation(view))}\n\n`);
  };
  const forward = (request: IncomingMessage, pathname: string, method = "GET") => {
    const headers = new Headers();
    for (const name of ["cookie", "origin", "x-house-connection"]) {
      const value = request.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    return fetch(`${inner}${pathname}`, { method, headers });
  };

  return {
    seed,
    agentEntered: (id: AgentId) => companions.delete(id),
    async handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
      const method = request.method ?? "GET";
      const pathname = url.pathname;
      if (method === "GET" && pathname.startsWith("/__dev/location/")) {
        const scene = pathname.slice("/__dev/location/".length);
        if (scene === "known") {
          seed();
          unsupported = false;
          const place = url.searchParams.get("place");
          if (place) setPlace(place);
        } else if (scene === "missing") location = null;
        else if (scene === "no-sender") { sender = null; location = null; }
        else if (scene === "unsupported") unsupported = true;
        else return false;
        tell();
        response.writeHead(302, { location: "/" }).end();
        return true;
      }
      const enter = method === "POST" && /^\/api\/rooms\/([^/]+)\/enter$/.exec(pathname);
      const pair = (method === "PUT" || method === "DELETE") && /^\/api\/outing\/companions\/([^/]+)$/.exec(pathname);
      const revoke = method === "DELETE" && /^\/api\/app\/devices\/([^/]+)$/.exec(pathname);
      const dm = method === "POST" && /^\/api\/dms\/([^/]+)\/say$/.exec(pathname);
      const read = method === "GET" && ["/api/house", "/api/app/devices", "/api/location/reads"].includes(pathname);
      if (!enter && !pair && !revoke && !dm && !read) return false;
      const floor = await forward(request, "/api/house");
      if (!floor.ok) return false;
      const view = await floor.json() as HousePersonView;
      if (!ownerView(view)) return false;
      if ((pair || revoke || dm) && request.headers.origin !== origin) {
        answer(response, 403, { error: "wrong-origin" });
        return true;
      }
      if (pathname === "/api/house") answer(response, 200, withLocation(view));
      else if (pathname === "/api/app/devices") answer(response, 200, { devices: devices.map((device) => ({ ...device, location_sender: device.id === sender?.id })) });
      else if (pathname === "/api/location/reads") answer(response, 200, { reads: reads.filter(({ requested_at }) => now() - Date.parse(requested_at) < 30 * 24 * HOUR) });
      else if (revoke) {
        const id = decodeURIComponent(revoke[1]!);
        devices = devices.filter((device) => device.id !== id);
        if (id === sender?.id) { sender = null; location = null; }
        answer(response, 204);
        tell();
      } else if (pair) {
        const agent = agents.find(({ id }) => id === decodeURIComponent(pair[1]!));
        const direct = view.direct.find(({ agent_id }) => agent_id === agent?.id);
        const away = withLocation(view).location_sharing!.outing;
        if (!agent || !direct) answer(response, 404, { error: "not-found" });
        else if (method === "PUT" && (!away || !view.away.some(({ kind, id }) => kind === "agent" && id === agent.id))) answer(response, 409, { error: "not-away" });
        else if (method === "PUT" && (unsupported || direct.send === "deployment-unsupported")) answer(response, 409, { error: "deployment-unsupported" });
        else {
          if (method === "PUT") companions.add(agent.id);
          else companions.delete(agent.id);
          answer(response, 204);
          tell();
        }
      } else if (dm) {
        if (!withLocation(view).direct.some(({ agent_id, outing }) => agent_id === decodeURIComponent(dm[1]!) && outing)) return false;
        answer(response, 409, { error: "agent-in-outing" });
      } else if (enter) {
        const room = decodeURIComponent(enter[1]!);
        const along = [...companions].sort();
        const entered = await forward(request, pathname, "POST");
        if (!entered.ok) {
          response.writeHead(entered.status, { "content-type": "application/json" }).end(await entered.text());
        } else {
          companions.clear();
          location = null;
          const arrived = await entered.json() as HousePersonView;
          const target = arrived.rooms.find(({ id }) => id === room);
          const space = target?.capacity == null ? along.length : Math.max(0, target.capacity - target.occupants.length);
          for (const id of along.slice(0, space)) await enterAgent(id, room);
          const updated = along.length === 0 ? arrived : await (await forward(request, "/api/house")).json() as HousePersonView;
          answer(response, 200, withLocation(updated));
        }
      }
      return true;
    },
    pipe(stream: IncomingMessage, response: ServerResponse) {
      let buffer = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const event = /^event: (house|ready)\ndata: (.*)$/.exec(frame);
          if (!event) {
            response.write(`${frame}\n\n`);
          } else {
            const data = JSON.parse(event[2]!);
            const ready = event[1] === "ready" ? data as HouseStreamReady : undefined;
            const view = ready?.house ?? data as HousePersonView;
            if (ownerView(view)) streams.set(response, view);
            else streams.delete(response);
            const house = withLocation(view);
            response.write(`event: ${event[1]}\ndata: ${JSON.stringify(ready ? { ...ready, house } : house)}\n\n`);
          }
        }
      });
      stream.on("end", () => response.end());
      response.on("close", () => streams.delete(response));
    },
  };
}
