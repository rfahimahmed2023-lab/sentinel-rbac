import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const list = window.matchMedia(query);
    list.addEventListener("change", notify);
    return () => list.removeEventListener("change", notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

/** Tables need this much room. Below it, lists turn into cards. */
export const useWide = () => useMediaQuery("(min-width: 768px)");

/** Whole seconds left until a moment, ticking once a second. 0 once it has passed. */
export function useCountdown(until: number | null): number {
  const left = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);
  const [, tick] = useState(0);
  const running = left() > 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [until, running]);
  return left();
}

/** Whole seconds since a moment, ticking once a second. */
export function useElapsed(since: string | null): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since ? Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000)) : 0;
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The same words as in index.html, because search engines read both. */
export const HOME_TITLE = "Heimdall | Role-Based Access Control with a Tamper-Evident Audit Log";

export function usePageTitle(title: string) {
  useEffect(() => { document.title = `${title} | Heimdall`; }, [title]);
}
