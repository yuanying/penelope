import { createHash, randomBytes } from "node:crypto";

import type { HouseAppTokenResponse, HouseLocationUpload } from "@penelope/contract";

export const DEFAULT_PLACE = "鎌倉・長谷のあたり";

export function locationScenes({ inner, now, login, locate, setLegacy }: {
  inner: string;
  now: () => number;
  login: (path: string) => Promise<Response>;
  locate: () => Promise<void>;
  setLegacy: (legacy: boolean) => Promise<void>;
}) {
  const device = async (name: string) => {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const callback = await login(`/auth/app/start?code_challenge=${challenge}&code_challenge_method=S256`);
    const code = new URL(callback.headers.get("location")!).searchParams.get("code");
    const exchange = await fetch(`${inner}/auth/app/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, device_name: name }),
    });
    if (!exchange.ok) throw new Error(`dev app login: ${exchange.status}`);
    return (await exchange.json() as HouseAppTokenResponse).token;
  };
  let token: string | undefined;
  const call = async (path: string, method: string, body?: HouseLocationUpload) => {
    const result = await fetch(`${inner}/api/app/location${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!result.ok) throw new Error(`dev location ${method} ${path}: ${result.status}`);
  };
  const select = () => call("/sender", "PUT");
  const clear = () => call("/sender", "DELETE");
  const known = async (place: string) => {
    await select();
    await call("", "PUT", { place, latitude: 0, longitude: 0, accuracy_m: 25, measured_at: new Date(now()).toISOString() });
  };
  return {
    async seed() {
      await device("Lee の iPhone mini");
      token = await device("Lee の iPhone 17");
      await known(DEFAULT_PLACE);
      await locate();
    },
    async show(scene: string, place: string | null): Promise<boolean> {
      if (token === undefined) return false;
      switch (scene) {
        case "known":
          await setLegacy(false);
          await known(place || DEFAULT_PLACE);
          return true;
        case "missing":
          await clear();
          await select();
          return true;
        case "no-sender":
          await clear();
          return true;
        case "unsupported":
          await setLegacy(true);
          return true;
        default:
          return false;
      }
    },
  };
}
