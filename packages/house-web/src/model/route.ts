export type Route = { at: "plan" } | { at: "outing" } | { at: "talk"; room?: string } | { at: "peek"; room: string } | { at: "dm"; agent?: string };

export function parseRoute(hash: string): Route {
  const [, name, id] = hash.split("/");
  if (name === "dm" && !id) return { at: "dm" };
  if (name === "talk" && !id) return { at: "talk" };
  if (name === "outing" && !id) return { at: "outing" };
  if ((name === "talk" || name === "peek" || name === "dm") && id) {
    try {
      const target = decodeURIComponent(id);
      return name === "dm" ? { at: name, agent: target } : { at: name, room: target };
    } catch {
      return { at: "plan" };
    }
  }
  return { at: "plan" };
}

export function hashOf(route: Route): string {
  if (route.at === "plan") return "#/";
  const pane = `#/${route.at}`;
  const id = route.at === "dm" ? route.agent : route.at === "outing" ? undefined : route.room;
  return id === undefined ? pane : `${pane}/${encodeURIComponent(id)}`;
}
