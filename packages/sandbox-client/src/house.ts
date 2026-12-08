// The one client in the sandbox that calls the house, the outgoing seam of
// ADR-0108: the runner's `reply` and `react`, the CLI `house` and the drawer
// all go through it.

import { configuredHttpUrl, isBearerToken } from "./endpoint.ts";

export type HouseConnection = { origin: URL; token: string };

export function houseConnection(env: Readonly<Record<string, string | undefined>>): HouseConnection | undefined {
  const origin = configuredHttpUrl(env.HOUSE_URL, "https-or-loopback");
  const token = env.HOUSE_TOKEN;
  if (origin && isBearerToken(token)) return { origin, token };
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
