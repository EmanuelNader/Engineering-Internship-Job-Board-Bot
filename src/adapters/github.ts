import type { SourceAdapter, RawPosting } from "@/lib/types";
import { adapterConfigs } from "@/config/adapters.config";
import { fetchHtml, collectFromTargets } from "./base";
import { parseInternshipListings } from "./github-readme";
import { getCachedResolvedUrl, resolveShortlinkUrl } from "@/lib/resolve-url";
import { canonicalAtsJobKey } from "@/lib/normalize";

function parseTarget(entry: string): { repo: string; path: string } {
  const hash = entry.indexOf("#");
  if (hash >= 0) {
    return { repo: entry.slice(0, hash), path: entry.slice(hash + 1) || "README.md" };
  }
  return { repo: entry, path: "README.md" };
}

export function githubMaxAgeDays(): number {
  const raw = process.env.GITHUB_MAX_AGE_DAYS;
  const n = raw ? Number(raw) : 14;
  return Number.isFinite(n) && n >= 1 ? n : 14;
}

export function createGithubAdapter(): SourceAdapter {
  const config = adapterConfigs.find((c) => c.name === "github");
  if (!config) throw new Error("GitHub config not found");

  const headers: Record<string, string> = {
    Accept: "application/vnd.github.raw",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const closedUrls = new Set<string>();

  return {
    name: "github",
    pollIntervalSec: config.pollIntervalSec,
    closedUrls,
    async fetchNewPostings(): Promise<RawPosting[]> {
      const maxAge = githubMaxAgeDays();
      closedUrls.clear();
      const openUrls = new Set<string>();
      const openAtsKeys = new Set<string>();

      const postings = await collectFromTargets(
        "github",
        config.companies,
        async (entry) => {
          const { repo, path } = parseTarget(entry);
          const [owner, repoName] = repo.split("/");
          const encodedPath = path.split("/").map(encodeURIComponent).join("/");
          const markdown = await fetchHtml(
            `https://api.github.com/repos/${owner}/${repoName}/contents/${encodedPath}`,
            headers
          );
          const listings = parseInternshipListings(markdown);
          for (const row of listings) {
            if (!row.url) continue;
            if (row.closed) {
              closedUrls.add(row.url);
              const cachedResolved = getCachedResolvedUrl(row.url);
              if (cachedResolved) closedUrls.add(cachedResolved);
            } else {
              openUrls.add(row.url);
              const key = canonicalAtsJobKey(row.url);
              if (key) openAtsKeys.add(key);
            }
          }
          const eligible = listings
            .filter((row) => !row.closed)
            .filter((row) => row.ageDays == null || row.ageDays <= maxAge);
          const resolved: RawPosting[] = [];
          const concurrency = 8;
          for (let i = 0; i < eligible.length; i += concurrency) {
            const batch = eligible.slice(i, i + concurrency);
            const items = await Promise.all(
              batch.map(async (row) => {
                const url = await resolveShortlinkUrl(row.url);
                openUrls.add(url);
                const key = canonicalAtsJobKey(url);
                if (key) openAtsKeys.add(key);
                return {
                  title: row.title,
                  company: row.company,
                  location: row.location,
                  url,
                  externalId: `${repo}#${path}#${row.url}`,
                  publishedAt: row.publishedAt?.toISOString(),
                  raw: { repo, path, ageDays: row.ageDays },
                };
              })
            );
            resolved.push(...items);
          }
          return resolved;
        },
        (entry) => entry
      );

      for (const closed of [...closedUrls]) {
        const key = canonicalAtsJobKey(closed);
        if (openUrls.has(closed) || (key && openAtsKeys.has(key))) {
          closedUrls.delete(closed);
        }
      }
      return postings;
    },
  };
}
