import { describe, it, expect, beforeEach, afterEach } from "vitest";
import nock from "nock";
import { resolveShortlinkUrl, isShortlinkUrl, clearResolveUrlCache } from "@/lib/resolve-url";

describe("resolveShortlinkUrl", () => {
  beforeEach(() => {
    nock.cleanAll();
    clearResolveUrlCache();
  });

  afterEach(() => {
    nock.cleanAll();
  });

  it("identifies known shortlink hosts", () => {
    expect(isShortlinkUrl("https://go.vansh.nyc/1JE?s=y")).toBe(true);
    expect(isShortlinkUrl("https://bit.ly/abc123")).toBe(true);
    expect(isShortlinkUrl("https://jobs.ashbyhq.com/coderabbit/123")).toBe(false);
    expect(isShortlinkUrl("not-a-url")).toBe(false);
  });

  it("returns non-shortlink URLs immediately without network calls", async () => {
    const url = "https://boards.greenhouse.io/figma/jobs/12345";
    expect(await resolveShortlinkUrl(url)).toBe(url);
  });

  it("follows HEAD redirects and caches the destination", async () => {
    const scope = nock("https://go.vansh.nyc")
      .head("/1JE?s=y")
      .reply(302, "", { Location: "https://jobs.ashbyhq.com/coderabbit/c30ab34a-98f3-4c41-b4ba-179bdbab32c9" });
    nock("https://jobs.ashbyhq.com")
      .head("/coderabbit/c30ab34a-98f3-4c41-b4ba-179bdbab32c9")
      .reply(200);

    const first = await resolveShortlinkUrl("https://go.vansh.nyc/1JE?s=y");
    expect(first).toBe("https://jobs.ashbyhq.com/coderabbit/c30ab34a-98f3-4c41-b4ba-179bdbab32c9");
    expect(scope.isDone()).toBe(true);

    // Second call hits cache without another HTTP request
    const second = await resolveShortlinkUrl("https://go.vansh.nyc/1JE?s=y");
    expect(second).toBe(first);
  });

  it("falls back to GET when HEAD returns 405", async () => {
    nock("https://go.vansh.nyc")
      .head("/abc")
      .reply(405);
    nock("https://go.vansh.nyc")
      .get("/abc")
      .reply(301, "", { Location: "https://boards.greenhouse.io/acme/jobs/999" });
    nock("https://boards.greenhouse.io")
      .head("/acme/jobs/999")
      .reply(200);

    const resolved = await resolveShortlinkUrl("https://go.vansh.nyc/abc");
    expect(resolved).toBe("https://boards.greenhouse.io/acme/jobs/999");
  });

  it("returns original URL on network error", async () => {
    nock("https://go.vansh.nyc")
      .head("/broken")
      .replyWithError("ECONNREFUSED");

    const resolved = await resolveShortlinkUrl("https://go.vansh.nyc/broken");
    expect(resolved).toBe("https://go.vansh.nyc/broken");
  });

  it("blocks redirects to private/loopback/metadata hosts and never probes non-shortlink targets", async () => {
    nock("https://go.vansh.nyc")
      .head("/ssrf-meta")
      .reply(302, "", { Location: "http://169.254.169.254/latest/meta-data/" });
    nock("https://go.vansh.nyc")
      .head("/ssrf-local")
      .reply(302, "", { Location: "http://127.0.0.1:8080/admin" });

    expect(await resolveShortlinkUrl("https://go.vansh.nyc/ssrf-meta")).toBe("https://go.vansh.nyc/ssrf-meta");
    expect(await resolveShortlinkUrl("https://go.vansh.nyc/ssrf-local")).toBe("https://go.vansh.nyc/ssrf-local");
  });
});
