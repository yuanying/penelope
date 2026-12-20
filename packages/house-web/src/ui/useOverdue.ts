import { useEffect, useState } from "react";

export function useOverdue(deadline: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const now = Date.now();
      setNow(now);
      if (now >= deadline) stop();
      else timer = setTimeout(check, Math.min(deadline - now, 60_000));
    };
    const stop = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    check();
    return stop;
  }, [deadline]);
  return deadline <= now;
}
