import { useCallback, useSyncExternalStore } from "react";

import { hashOf, parseRoute, type Route } from "../model/route.ts";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

/** `replace` leaves no step for the browser's back button to return to. */
export function useRoute(): [Route, (route: Route, replace?: boolean) => void] {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const go = useCallback((route: Route, replace = false) => {
    if (replace) {
      window.history.replaceState(null, "", hashOf(route));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } else {
      window.location.hash = hashOf(route);
    }
  }, []);
  return [parseRoute(hash), go];
}
