// The one client in the sandbox that calls the house, the outgoing seam of
// ADR-0108: the runner's `reply` and `react`, the CLI `house` and the drawer
// all go through it.

export type HouseConnection = { origin: URL; token: string };

export function houseConnection(env: Readonly<Record<string, string | undefined>>): HouseConnection | undefined {
  const origin = originOf(env.HOUSE_URL);
  const token = env.HOUSE_TOKEN;
  if (origin && token && /^[a-zA-Z0-9._~+/-]+=*$/.test(token)) return { origin, token };
}

export class HouseClient {
  private readonly connection: HouseConnection;
  private readonly fetch: typeof fetch | undefined;

  constructor(connection: HouseConnection, request?: typeof fetch) {
    this.connection = connection;
    this.fetch = request;
  }

  /** Calls `/v1/agent/<path>` of the house's API for agents. */
  request(
    method: "GET" | "POST" | "PUT" | "DELETE", path: string,
    { body, signal, redirect = "manual" }: { body?: string | undefined; signal?: AbortSignal; redirect?: "manual" | "error" } = {},
  ): Promise<Response> {
    return (this.fetch ?? fetch)(new URL(`/v1/agent/${path}`, this.connection.origin), {
      method,
      headers: { authorization: `Bearer ${this.connection.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body }),
      redirect,
      ...(signal ? { signal } : {}),
    });
  }
}

function originOf(raw: string | undefined): URL | undefined {
  const url = raw && URL.parse(raw);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return;
  if (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) return url;
}
