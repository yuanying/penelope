import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { ATTEMPT_TTL_MS, GitHubOAuth, refused } from "@penelope/github-oauth";

import { HOUSE_ERRORS, type HouseAppTokenResponse } from "@penelope/contract";

import type { HouseConfig, Person } from "./config.ts";
import type { House } from "./house.ts";
import { appTokenOf } from "./input.ts";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GRANT_TTL_MS = 5 * 60_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const random = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

type CookieName = "house_oauth" | "house_session";
type Settings = HouseConfig["auth"]["github"];
type Attempt = { nonce: string; challenge?: string };
type Grant = { person: Person; githubId: number; challenge: string; expires: number };

function appRedirect(key: "code" | "error", value: string) {
  return {
    kind: "app-redirect" as const,
    location: `penelope://auth?${new URLSearchParams({ [key]: value })}`,
    error: key === "error" ? value : undefined,
  };
}

function bearerOf(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization ?? "";
  if (/^Bearer(?:[\t ,]|$)/i.test(header)) return header.slice(6).trim();
}

export class PeopleLogin {
  private readonly settings: Settings;
  private readonly oauth: GitHubOAuth<Attempt>;
  private readonly grants = new Map<string, Grant>();
  private readonly house: House;
  private readonly now: () => number;
  private readonly secure: boolean;

  constructor(settings: Settings, house: House, now: () => number, request?: typeof fetch) {
    this.settings = settings;
    this.oauth = new GitHubOAuth({ settings, now, request });
    this.house = house;
    this.now = now;
    this.secure = settings?.origin.startsWith("https:") ?? false;
  }

  appUnavailable() {
    if (!this.settings) return refused(503, "login-not-configured");
    if (!this.secure) return refused(503, "app-login-requires-https");
  }

  start(request: IncomingMessage, app?: URLSearchParams) {
    let challenge: string | undefined;
    if (app) {
      const unavailable = this.appUnavailable();
      if (unavailable) return unavailable;
      const [value, ...duplicates] = app.getAll("code_challenge");
      const methods = app.getAll("code_challenge_method");
      if (!value || !TOKEN.test(value) || Buffer.from(value, "base64url").toString("base64url") !== value || duplicates.length || methods.length !== 1 || methods[0] !== "S256") {
        return refused(400, "invalid-code-challenge");
      }
      challenge = value;
    }
    const nonce = this.readCookie(request, "house_oauth") ?? random();
    const result = this.oauth.start({ nonce, challenge });
    return result.kind === "refused" ? result : { ...result, cookie: this.cookie("house_oauth", nonce, ATTEMPT_TTL_MS) };
  }

  async callback(request: IncomingMessage, query: URLSearchParams) {
    const nonce = this.readCookie(request, "house_oauth");
    let app = false;
    const result = await this.oauth.callback(query, (attempt) => {
      if (attempt.nonce !== nonce) return false;
      app = attempt.challenge !== undefined;
      return true;
    });
    if (result.kind === "refused") {
      return app && result.code !== "login-expired" ? appRedirect("error", result.code) : result;
    }
    const { challenge } = result.context;
    const disallowed = () => challenge ? appRedirect("error", "account-not-allowed") : refused(403, "account-not-allowed");
    const person = result.profile.login ? this.house.person(result.profile.login) : undefined;
    if (!person) return disallowed();
    const rawAvatar = result.profile.avatarUrl;
    const url = rawAvatar && URL.parse(rawAvatar);
    const avatar = url && url.protocol === "https:" && !url.username && !url.password ? url.href : null;
    const profile = { id: result.profile.id, avatar };
    const now = this.now();
    if (challenge) {
      if (!this.house.isOwner(person) || !this.house.devices.pinPerson(person, profile)) return disallowed();
      for (const [key, grant] of this.grants) if (grant.expires <= now) this.grants.delete(key);
      const code = random();
      this.grants.set(digest(code), { person, githubId: profile.id, challenge, expires: now + GRANT_TTL_MS });
      return appRedirect("code", code);
    }
    const token = random();
    if (!this.house.devices.createPersonSession({ kind: "cookie", person, id: digest(token), expires: now + SESSION_TTL_MS }, profile, now)) {
      return disallowed();
    }
    return { kind: "signed-in" as const, cookie: this.cookie("house_session", token, SESSION_TTL_MS) };
  }

  exchange(body: unknown) {
    const { code, code_verifier, device_name } = appTokenOf(body);
    const key = digest(code);
    const grant = this.grants.get(key);
    const now = this.now();
    if (!grant || grant.expires <= now || createHash("sha256").update(code_verifier).digest("base64url") !== grant.challenge) {
      return refused(400, "invalid-grant");
    }
    const token = random();
    if (!this.house.devices.createAppDevice(grant.person, grant.githubId, digest(token), device_name, now)) {
      return refused(400, "invalid-grant");
    }
    this.grants.delete(key);
    return { kind: "issued" as const, body: { token } satisfies HouseAppTokenResponse };
  }

  credential(request: IncomingMessage) {
    const bearer = bearerOf(request);
    if (bearer !== undefined) return this.secure && TOKEN.test(bearer) ? this.house.devices.appDevice(digest(bearer)) : undefined;
    const token = this.readCookie(request, "house_session");
    return token ? this.house.devices.personSession(digest(token), this.now()) : undefined;
  }

  logout(request: IncomingMessage) {
    if (bearerOf(request) !== undefined) {
      return this.credential(request) ? refused(403, "wrong-credential") : refused(401, HOUSE_ERRORS.unauthorized);
    }
    if (!this.settings || request.headers.origin !== this.settings.origin) return refused(403, "wrong-origin");
    const token = this.readCookie(request, "house_session");
    const sessionId = token ? digest(token) : undefined;
    if (sessionId) this.house.devices.revokePersonSession(sessionId);
    return { kind: "signed-out" as const, sessionId, cookie: this.cookie("house_session", "", 0) };
  }

  private cookie(name: CookieName, value: string, maxAge: number): string {
    const sameSite = name === "house_oauth" ? "Lax" : "Strict";
    return `${this.cookieName(name)}=${value}; Path=/; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge / 1000}${this.secure ? "; Secure" : ""}`;
  }

  private cookieName(name: CookieName): string {
    return this.secure ? `__Host-${name}` : name;
  }

  private readCookie(request: IncomingMessage, name: CookieName): string | undefined {
    const prefix = `${this.cookieName(name)}=`;
    const matches = (request.headers.cookie ?? "").split(";").map((part) => part.trim()).filter((part) => part.startsWith(prefix));
    const value = matches.length === 1 ? matches[0]!.slice(prefix.length) : undefined;
    return value && TOKEN.test(value) ? value : undefined;
  }
}
