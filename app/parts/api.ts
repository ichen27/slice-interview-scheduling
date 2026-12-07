// How every screen talks to the app's server code: one function to call a route, and one hook to
// read from one. A refusal comes back as a sentence, which the screen shows as it is.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/** A refusal from the server: its sentence, and the status that says what kind it is. */
export class Refusal extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Calls one of the app's routes and returns what it answers. Throws a Refusal otherwise. */
export async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Refusal(0, "The app could not be reached. Check your connection and try again.");
  }
  const answer = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Refusal(response.status, answer?.error ?? "Something went wrong. Try again.");
  return answer as T;
}

export interface Loaded<T> {
  data: T | null;
  /** What went wrong, in the server's own words. */
  error: Refusal | null;
  loading: boolean;
  /** Reads it again, keeping what is shown until the new answer arrives. */
  reload: () => Promise<void>;
}

/** Reads a route when the screen opens, and again whenever its address changes. */
export function useLoad<T>(path: string | null): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: Refusal | null; loading: boolean }>({ data: null, error: null, loading: path !== null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (path === null) return;
    const mine = ++latest.current;
    setState((before) => ({ ...before, loading: true }));
    try {
      const data = await call<T>("GET", path);
      if (mine === latest.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (mine === latest.current) setState({ data: null, error: error as Refusal, loading: false });
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { ...state, reload };
}

/** What the person looking may do, so a screen offers only what will work. */
export interface Can {
  read: boolean;
  review: boolean;
  run: boolean;
  admin: boolean;
}
export const useCan = (): Can | null => useLoad<{ can: Can }>("/api/me").data?.can ?? null;

/**
 * Runs one change: `busy` is true while it runs and `error` holds the server's sentence if it is
 * refused. Returns what the change answered, or null when it was refused.
 */
export function useAction(): { busy: boolean; error: string | null; clear: () => void; run: <T>(work: () => Promise<T>) => Promise<T | null> } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(work: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Something went wrong. Try again.");
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, clear: () => setError(null), run };
}

const watch = (changed: () => void) => {
  // The kit says "slice:moved" when a screen is shown without loading the page again.
  window.addEventListener("popstate", changed);
  window.addEventListener("slice:moved", changed);
  return () => {
    window.removeEventListener("popstate", changed);
    window.removeEventListener("slice:moved", changed);
  };
};
/** What follows "?" in the address, kept current as the person moves between screens. */
export function useQuery(): URLSearchParams {
  const search = useSyncExternalStore(watch, () => window.location.search);
  return useMemo(() => new URLSearchParams(search), [search]);
}
