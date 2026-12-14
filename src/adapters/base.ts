import type { RawPosting, SourceName } from "@/lib/types";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";

export class AdapterError extends Error {
  constructor(public readonly source: SourceName, message: string, public readonly cause?: Error) {
    super(`[${source}] ${message}`);
    this.name = "AdapterError";
  }
}

interface JsonOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = process.env.VITEST ? 1 : 250;
const DEFAULT_CONCURRENCY = 6;

class HttpStatusError extends Error {
  constructor(public readonly statusCode: number, statusMessage?: string) {
    super(`HTTP ${statusCode}: ${statusMessage}`);
    this.name = "HttpStatusError";
  }
}

function isTransientError(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return err.statusCode === 429 || (err.statusCode >= 500 && err.statusCode < 600);
  }
  if (err instanceof Error && /timed out/i.test(err.message)) {
    return true;
  }
  return false;
}

function requestOnce(url: string, opts?: JsonOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const isHttps = url.startsWith("https:");
    const fn = isHttps ? httpsRequest : httpRequest;
    let settled = false;
    const finish = (err?: Error, body?: string) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(body ?? "");
    };

    const req = fn(
      url,
      {
        method: opts?.method ?? "GET",
        timeout: timeoutMs,
        headers: {
          "User-Agent": "InternshipJobBoardBot/1.0",
          ...(opts?.body ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      },
      (res) => {
        let body = "";
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) {
          finish(new HttpStatusError(res.statusCode, res.statusMessage));
          res.resume();
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => finish(undefined, body));
        res.on("error", (err) => finish(err));
      }
    );
    req.setTimeout(timeoutMs, () => {
      finish(new Error(`Request timed out after ${timeoutMs}ms`));
      req.destroy();
    });
    req.on("error", (err) => finish(err));
    if (opts?.body) req.write(opts.body);
    req.end();
  });
}

async function requestJson(url: string, opts?: JsonOptions): Promise<string> {
  const retries = opts?.retries ?? DEFAULT_RETRIES;
  const baseDelay = opts?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  let attempt = 0;
  while (true) {
    try {
      return await requestOnce(url, opts);
    } catch (err) {
      if (attempt >= retries || !isTransientError(err)) {
        throw err;
      }
      const delay = baseDelay * 2 ** attempt;
      attempt++;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export async function fetchJson<T>(url: string, opts?: JsonOptions): Promise<T> {
  const body = await requestJson(url, opts);
  return JSON.parse(body) as T;
}

export async function fetchHtml(url: string, headers?: Record<string, string>): Promise<string> {
  return requestJson(url, { headers });
}

/** Fetch targets with bounded concurrency so one HTTP failure does not abort the rest. */
export async function collectFromTargets<T, R>(
  source: SourceName,
  items: T[],
  fetchOne: (item: T) => Promise<R[]>,
  label: (item: T) => string,
  concurrency = DEFAULT_CONCURRENCY
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[][] = new Array(items.length);
  const failures: string[] = [];
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  async function worker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx];
      try {
        results[idx] = await fetchOne(item);
      } catch (err) {
        const message = (err as Error).message;
        failures.push(label(item));
        results[idx] = [];
        console.error(`[${source}] Failed fetching ${label(item)}: ${message}`);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (failures.length === items.length) {
    throw new AdapterError(source, `Failed fetching all targets (${failures.join(", ")})`);
  }
  return results.flat();
}

export function normalizeTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

export function normalizeCompany(company: string): string {
  return company.trim().replace(/\s+/g, " ").toLowerCase();
}