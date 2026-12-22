// Best-effort fixed-window limiter. State lives in this server instance's memory,
// so on serverless each instance counts separately; it only slows down abuse.
// The map is hard-capped: when full, expired windows go first, then the oldest.
// Signed-in `python:<userId>` keys live in their own map, so a flood of spoofed
// anonymous keys (ip:/ua:/submit:) can never evict a user's Python limiter.
const MAX_KEYS = 10_000;
type Windows = Map<string, { start: number; count: number }>;
const anonymousWindows: Windows = new Map();
const pythonWindows: Windows = new Map();
const PROTECTED_PREFIX = "python:";

export function rateLimited(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now(),
): boolean {
  const windows = key.startsWith(PROTECTED_PREFIX)
    ? pythonWindows
    : anonymousWindows;
  const w = windows.get(key);
  if (w && now - w.start < windowMs) {
    w.count += 1;
    return w.count > max;
  }
  if (w) windows.delete(key); // re-insert below so Map order stays oldest-first
  if (windows.size >= MAX_KEYS) {
    for (const [k, old] of windows) {
      if (now - old.start < windowMs) break; // oldest first: the rest are live
      windows.delete(k);
    }
    while (windows.size >= MAX_KEYS) {
      const oldest = windows.keys().next().value;
      if (oldest === undefined) break;
      windows.delete(oldest);
    }
  }
  windows.set(key, { start: now, count: 1 });
  return false;
}

export function rateLimitSize(): number {
  return anonymousWindows.size + pythonWindows.size;
}

// Client address for anonymous rate limiting. Assumes the app runs behind Vercel (or
// a single trusted proxy): Vercel overwrites x-real-ip / x-forwarded-for with the
// real client address, and the LAST x-forwarded-for entry is the one the nearest
// proxy appended, so a client-sent prefix cannot spoof it. Without a proxy these
// headers are client-controlled and anonymous limits are only best-effort; with no
// address at all we fall back to a user-agent fingerprint instead of one shared
// bucket for everybody.
export function clientKey(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return `ip:${real.slice(0, 64)}`;
  const forwarded = headers.get("x-forwarded-for")?.split(",");
  const last = forwarded?.[forwarded.length - 1]?.trim();
  if (last) return `ip:${last.slice(0, 64)}`;
  return `ua:${(headers.get("user-agent") ?? "").slice(0, 120)}|${(headers.get("accept-language") ?? "").slice(0, 40)}`;
}

// In-flight cap: at most one running job per key (e.g. one Python judge per user).
// Returns an idempotent release function, or null if the key is already running.
// Callers must release in a `finally`. In-memory like the limiter above, so on
// serverless each instance counts separately.
const inFlight = new Set<string>();

export function tryEnter(key: string): (() => void) | null {
  if (inFlight.has(key)) return null;
  inFlight.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlight.delete(key);
  };
}

export function inFlightSize(): number {
  return inFlight.size;
}
