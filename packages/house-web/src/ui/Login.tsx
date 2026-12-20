// The house's name is its residents' to see, so nothing of the house is shown here.
import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";

import { hashOf, parseRoute } from "../model/route.ts";
import { words } from "./words.ts";

const returnKey = "house-login-dm";

// Only carry a recipient through sign-in in this tab, never an arbitrary URL.
function rememberDm() {
  const route = parseRoute(window.location.hash);
  try {
    if (route.at === "dm" && route.agent) {
      sessionStorage.setItem(returnKey, JSON.stringify({ agent: route.agent, until: Date.now() + 10 * 60_000 }));
    } else sessionStorage.removeItem(returnKey);
  } catch { /* Sign-in works without storage. */ }
}

export function returnToDm() {
  try {
    const saved = sessionStorage.getItem(returnKey);
    sessionStorage.removeItem(returnKey);
    if (!saved || window.location.hash) return;
    const { agent, until } = JSON.parse(saved);
    if (typeof agent === "string" && agent && until > Date.now()) {
      window.history.replaceState(null, "", hashOf({ at: "dm", agent }));
    }
  } catch { /* Start with the floor when storage is unavailable. */ }
}

export function Login() {
  return (
    <Center minHeight="100dvh" padding={6}>
      <main className="login">
        <img src="/icon.svg" width={72} height={72} alt="" />
        <h1>{words.loginTitle}</h1>
        <Button label={words.login} variant="primary" size="lg" href="/auth/github/start" onClick={rememberDm} />
        <p className="muted">{words.loginNote}</p>
      </main>
    </Center>
  );
}
