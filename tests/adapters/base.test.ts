import { describe, it, expect, afterEach } from "vitest";
import nock from "nock";
import { fetchJson, collectFromTargets } from "@/adapters/base";

describe("fetchJson", () => {
  afterEach(() => {
    nock.cleanAll();
  });

  it("times out hung requests so one board cannot stall backfill", async () => {
    nock("https://example.test").get("/slow").delayConnection(400).reply(200, { ok: true });
    await expect(fetchJson("https://example.test/slow", { timeoutMs: 50, retries: 0 })).rejects.toThrow(/timed out/i);
  });

  it("retries transient 429 and 5xx errors with backoff and succeeds", async () => {
    nock("https://example.test")
      .get("/flaky")
      .reply(429, "rate limited")
      .get("/flaky")
      .reply(503, "unavailable")
      .get("/flaky")
      .reply(200, { ok: true });

    const data = await fetchJson<{ ok: boolean }>("https://example.test/flaky", { retries: 2, retryDelayMs: 1 });
    expect(data).toEqual({ ok: true });
  });

  it("does not retry non-transient 404 errors", async () => {
    nock("https://example.test")
      .get("/missing")
      .reply(404, "not found");

    await expect(fetchJson("https://example.test/missing", { retries: 2, retryDelayMs: 1 })).rejects.toThrow(/HTTP 404/);
  });
});

describe("collectFromTargets", () => {
  it("runs targets with bounded concurrency and preserves order", async () => {
    let active = 0;
    let peak = 0;
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const results = await collectFromTargets(
      "greenhouse",
      items,
      async (n) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return [n * 10];
      },
      (n) => String(n),
      3
    );
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    expect(results).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
  });
});
