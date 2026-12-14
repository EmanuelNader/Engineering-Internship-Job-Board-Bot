import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";

const SHORTLINK_HOSTS = new Set([
  "go.vansh.nyc",
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "ow.ly",
  "rb.gy",
  "shorturl.at",
  "cutt.ly",
  "rebrand.ly",
  "tiny.cc",
]);

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 5_000;

interface CacheEntry {
  resolved: string;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

export function clearResolveUrlCache(): void {
  cache.clear();
}

export function isShortlinkUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return SHORTLINK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

interface ProbeResult {
  statusCode: number;
  location?: string;
}

function probeRedirect(url: string, method: "HEAD" | "GET", timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const fn = url.startsWith("https:") ? httpsRequest : httpRequest;
    let settled = false;
    const finish = (err?: Error, res?: ProbeResult) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(res!);
    };

    const req = fn(
      url,
      {
        method,
        timeout: timeoutMs,
        headers: {
          "User-Agent": "InternshipJobBoardBot/1.0",
        },
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        const rawLocation = res.headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        res.destroy();
        finish(undefined, { statusCode, location });
      }
    );

    req.setTimeout(timeoutMs, () => {
      finish(new Error(`Redirect probe timed out after ${timeoutMs}ms`));
      req.destroy();
    });
    req.on("error", (err) => finish(err));
    req.end();
  });
}

function setCached(key: string, resolved: string, ttlMs: number): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, { resolved, expiresAt: Date.now() + ttlMs });
}

export interface ResolveUrlOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  cacheTtlMs?: number;
}

/**
 * Resolve known shortlink redirectors (e.g. go.vansh.nyc) to their canonical ATS destination URL.
 * Non-shortlink URLs return immediately without network I/O; failures fall back to the original URL.
 */
export async function resolveShortlinkUrl(url: string, opts?: ResolveUrlOptions): Promise<string> {
  if (!isShortlinkUrl(url)) return url;

  const now = Date.now();
  const cached = cache.get(url);
  if (cached && cached.expiresAt > now) {
    return cached.resolved;
  }

  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = opts?.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const cacheTtlMs = opts?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  let current = url;
  try {
    for (let hop = 0; hop < maxRedirects; hop++) {
      let res = await probeRedirect(current, "HEAD", timeoutMs);
      if (res.statusCode === 405 || res.statusCode === 403 || res.statusCode === 501) {
        res = await probeRedirect(current, "GET", timeoutMs);
      }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.location) {
        current = new URL(res.location, current).toString();
        continue;
      }
      break;
    }
    setCached(url, current, cacheTtlMs);
    return current;
  } catch {
    return url;
  }
}
