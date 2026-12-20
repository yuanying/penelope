import { useCallback, useSyncExternalStore } from "react";

import { hashOf, parseRoute, type Route } from "../model/route.ts";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

/** `replace` leaves no step for the browser's back button to return to. */
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const go = useCallback((route: Route, replace = false) => {
    if (route.at === "dm") {
      // Keep the underlying floor (including a peek) on this history
      // entry. Changing recipient never builds a stack of private chats.
      const current = parseRoute(window.location.hash);
      if (current.at === "dm" || replace) window.history.replaceState(current.at === "dm" ? window.history.state : null, "", hashOf(route));
      else window.history.pushState({ floor: hashOf(current) }, "", hashOf(route));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else if (replace) {
      window.history.replaceState(null, "", hashOf(route));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else {
      window.location.hash = hashOf(route);
    }
  }, []);
  const current = parseRoute(hash);
  const dm = current.at === "dm" ? current : undefined;
  const floor = dm ? parseRoute(window.history.state?.floor ?? "#/") : current;
  const closeDm = () => {
    // Only an entry pushed from the floor has somewhere safe to go back to.
    if (window.history.state?.floor) window.history.back();
    else go(floor, true);
  };
  return [floor, go, dm, closeDm] as const;
}
