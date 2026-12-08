export function configuredHttpUrl(raw: string | undefined, mode: "base" | "root" | "https-or-loopback"): URL | undefined {
  const url = URL.parse(raw ?? "");
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username || url.password || url.search || url.hash || (mode !== "base" && url.pathname !== "/")) return;
  if (mode === "https-or-loopback" && url.protocol === "http:" && !["127.0.0.1", "[::1]"].includes(url.hostname)) return;
  return url;
}

export function isBearerToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9._~+/-]+=*$/.test(value);
}
