import { createCipheriv, createECDH, ECDH, hkdfSync, type KeyObject, randomBytes, randomUUID, sign } from "node:crypto";
import { type ClientHttp2Session, connect, constants, sensitiveHeaders } from "node:http2";

import type { HouseApnsApprovalPayload, HouseApnsApprovalPreview, HouseApnsEnvelope, HouseApnsRegistrationRequest,
  HouseApnsSpeechPayload, HouseApnsSpeechPreview } from "@penelope/contract";

type Environment = HouseApnsRegistrationRequest["environment"];
const ORIGINS: Record<Environment, string> = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};
const JWT_LIFETIME_MS = 50 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const SESSION_IDLE_TIMEOUT_MS = 60_000;
const PAYLOAD_MAX_BYTES = 4096;

export type ApnsSettings = { key: KeyObject; keyId: string; teamId: string; topic: string };
export type ApnsRequest = { environment: Environment; token: string; body: string; priority: 5 | 10 };
export type ApnsResponse = { status: number; reason?: string };
export type ApnsSend = (request: ApnsRequest) => Promise<ApnsResponse>;

export class ApnsClient {
  private readonly sessions = new Map<Environment, ClientHttp2Session>();
  private token?: { jwt: string; issuedAt: number };

  private readonly settings: ApnsSettings;
  private readonly now: () => number;
  private readonly origins: Record<Environment, string>;
  private readonly requestTimeoutMs: number;

  constructor(settings: ApnsSettings, now: () => number, origins = ORIGINS, requestTimeoutMs = REQUEST_TIMEOUT_MS) {
    this.settings = settings;
    this.now = now;
    this.origins = origins;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  readonly send: ApnsSend = ({ environment, token, body, priority }) => new Promise((resolve, reject) => {
    const session = this.session(environment);
    const stream = session.request({
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${this.jwt()}`,
      [sensitiveHeaders]: ["authorization", ":path"],
      "apns-topic": this.settings.topic,
      "apns-push-type": "alert",
      "apns-priority": String(priority),
      "content-type": "application/json",
    });
    const timer = setTimeout(() => {
      reject(new Error("APNs request timed out"));
      if (this.sessions.get(environment) === session) this.sessions.delete(environment);
      session.destroy();
    }, this.requestTimeoutMs).unref();
    let status = 0;
    let text = "";
    stream.setEncoding("utf8");
    stream.on("response", (headers) => { status = Number(headers[":status"]); });
    stream.on("data", (chunk: string) => {
      if (text.length + chunk.length <= 1024) text += chunk;
      else stream.close(constants.NGHTTP2_CANCEL);
    });
    stream.once("error", reject);
    stream.once("end", () => {
      if (!status) return;
      let reason: unknown;
      if (text !== "") {
        try { reason = JSON.parse(text)?.reason; } catch { reason = undefined; }
      }
      resolve(typeof reason === "string" ? { status, reason } : { status });
    });
    stream.once("close", () => {
      clearTimeout(timer);
      reject(new Error("APNs stream closed"));
    });
    stream.end(body);
  });

  close(): void {
    for (const session of this.sessions.values()) session.destroy();
    this.sessions.clear();
  }

  private jwt(): string {
    const now = this.now();
    if (!this.token || now - this.token.issuedAt >= JWT_LIFETIME_MS) {
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const { key, keyId, teamId } = this.settings;
      const claims = `${encode({ alg: "ES256", kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(now / 1000) })}`;
      const signature = sign("sha256", Buffer.from(claims), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
      this.token = { jwt: `${claims}.${signature}`, issuedAt: now };
    }
    return this.token.jwt;
  }

  private session(environment: Environment): ClientHttp2Session {
    const existing = this.sessions.get(environment);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const session = connect(this.origins[environment]);
    session.on("error", () => session.destroy());
    session.once("close", () => {
      if (this.sessions.get(environment) === session) this.sessions.delete(environment);
    });
    session.setTimeout(SESSION_IDLE_TIMEOUT_MS, () => session.destroy());
    session.unref();
    this.sessions.set(environment, session);
    return session;
  }
}

export function publicKeyOf(value: string): Buffer | undefined {
  if (value.length !== 88) return;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 65 || bytes[0] !== 4 || bytes.toString("base64") !== value) return;
  try {
    ECDH.convertKey(bytes, "prime256v1");
    return bytes;
  } catch {
    return;
  }
}

export function speechPayload(publicKey: Buffer, messageId: string, badge: number, preview: HouseApnsSpeechPreview): string | undefined {
  const aps = { "mutable-content": 1, sound: "default", badge, alert: { title: "Penelope", body: "新しい発言があります" } } as const;
  const line = preview.text.trim().split(/\r?\n/, 1)[0]!;
  const chars = [...line].slice(0, 200);
  for (let length = chars.length; ; length = Math.floor(length / 2)) {
    const plaintext = JSON.stringify({ ...preview, text: chars.slice(0, length).join("") });
    const e = seal(publicKey, messageId, plaintext);
    const body = JSON.stringify({ aps, messageId, kind: "speech", e } satisfies HouseApnsSpeechPayload);
    if (Buffer.byteLength(body) <= PAYLOAD_MAX_BYTES) return body;
    if (length === 0) return;
  }
}

export function approvalPayload(publicKey: Buffer, preview: HouseApnsApprovalPreview): string | undefined {
  const messageId = randomUUID();
  const aps = { "mutable-content": 1, sound: "default", alert: { title: "Penelope", body: "承認待ちがあります" } } as const;
  const e = seal(publicKey, messageId, JSON.stringify(preview));
  const body = JSON.stringify({ aps, messageId, kind: "approval", e } satisfies HouseApnsApprovalPayload);
  if (Buffer.byteLength(body) <= PAYLOAD_MAX_BYTES) return body;
}

function seal(publicKey: Buffer, messageId: string, plaintext: string): HouseApnsEnvelope {
  const ephemeral = createECDH("prime256v1");
  const epk = ephemeral.generateKeys();
  const salt = Buffer.concat([epk, publicKey]);
  const key = Buffer.from(hkdfSync("sha256", ephemeral.computeSecret(publicKey), salt, "natsumi-push-v1", 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(messageId, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, epk: epk.toString("base64"), nonce: nonce.toString("base64"), ct: ct.toString("base64") };
}
