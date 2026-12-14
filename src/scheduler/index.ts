import type { SourceAdapter, RawPosting } from "@/lib/types";
import { prisma } from "@/db/client";
import { detectLevel, detectRoleFamily, detectRoleTitles, dedupHash, contentHash, titleCompanyHash, isUsLocation } from "@/lib/normalize";
import { sameJobAlreadyStored } from "@/lib/same-job";
import { filterEnabledRoleFamilies } from "@/config/roles.config";
import { isFreshForDiscord, sortNewestFirst, startOfUtcDay } from "@/lib/freshness";
import { resolveAtsPublishedAt } from "@/lib/ats-published-at";

export function trimRawMetadata(raw?: Record<string, unknown>): string | null {
  if (!raw) return null;
  const slim: Record<string, string> = {};
  if (typeof raw.postedOn === "string" && raw.postedOn.trim()) slim.postedOn = raw.postedOn;
  if (typeof raw.postedDate === "string" && raw.postedDate.trim()) slim.postedDate = raw.postedDate;
  return Object.keys(slim).length > 0 ? JSON.stringify(slim) : null;
}

export class SourcesManager {
  private timers: Map<string, NodeJS.Timeout> = new Map();
  private inFlight: Set<string> = new Set();
  private running = false;

  constructor(
    private readonly adapters: SourceAdapter[],
    private readonly onNewPosting: (posting: Omit<RawPosting, "location"> & { location: string | null; roleFamily: string[]; roleTitles: string[]; level: string; sourceName: string; postedAt?: Date }, dedupHash: string) => Promise<void>,
    private readonly onError: (source: string, error: Error) => void,
    private readonly liveSince: Date = startOfUtcDay(new Date()),
    private readonly afterAdapter?: (adapter: SourceAdapter) => Promise<void>
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;

    for (const adapter of this.adapters) {
      const scheduleNext = () => {
        if (!this.running) return;
        const timer = setTimeout(() => {
          this.timers.delete(adapter.name);
          void run();
        }, adapter.pollIntervalSec * 1000);
        this.timers.set(adapter.name, timer);
      };

      const run = async () => {
        if (!this.running || this.inFlight.has(adapter.name)) return;
        try {
          await this.runAdapter(adapter);
        } finally {
          scheduleNext();
        }
      };

      void run();
    }
  }

  stop(): void {
    this.running = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  async runOnce(sourceName: string): Promise<void> {
    const adapter = this.adapters.find((a) => a.name === sourceName);
    if (!adapter) throw new Error(`Adapter not found: ${sourceName}`);
    await this.runAdapter(adapter);
  }

  private async runAdapter(adapter: SourceAdapter): Promise<void> {
    if (this.inFlight.has(adapter.name)) return;
    this.inFlight.add(adapter.name);
    let ingested = 0;
    let droppedNonIntern = 0;
    let droppedUnclassified = 0;
    let droppedNonUS = 0;
    let droppedDuplicate = 0;
    let lastError: string | null = null;

    try {
      const rawPostings = sortNewestFirst(await adapter.fetchNewPostings());

      for (const raw of rawPostings) {
        const level = detectLevel(raw.title, raw);
        if (!level) {
          droppedNonIntern++;
          continue;
        }

        if (!isUsLocation(raw.location)) {
          droppedNonUS++;
          continue;
        }

        const roleFamilies = filterEnabledRoleFamilies(detectRoleFamily(raw.title, raw));
        if (roleFamilies.length === 0) {
          droppedUnclassified++;
          continue;
        }

        const roleTitles = detectRoleTitles(raw.title, roleFamilies, raw);
        const hash = dedupHash(adapter.name, raw.externalId ?? "", raw.title, raw.company);
        const contentHashValue = contentHash(raw.title, raw.company, raw.url);
        const titleKey = titleCompanyHash(raw.title, raw.company);

        if (await sameJobAlreadyStored(hash, contentHashValue, titleKey, raw.url)) {
          droppedDuplicate++;
          continue;
        }

        const publishedAt = raw.publishedAt ? new Date(raw.publishedAt) : null;
        const fresh = isFreshForDiscord(publishedAt, this.liveSince, adapter.name);

        await prisma.posting.upsert({
          where: { dedupHash: hash },
          create: {
            dedupHash: hash,
            contentHash: contentHashValue,
            externalId: raw.externalId ?? "",
            sourceName: adapter.name,
            kind: "job",
            level,
            title: raw.title.trim().replace(/\s+/g, " "),
            company: raw.company,
            location: raw.location,
            roleFamily: JSON.stringify(roleFamilies),
            roleTitles: JSON.stringify(roleTitles),
            url: raw.url,
            publishedAt,
            raw: trimRawMetadata(raw.raw),
            postedAt: fresh ? null : new Date(),
            titleKey,
          },
          update: {},
        });

        const existing = await prisma.posting.findUnique({ where: { dedupHash: hash } });
        if (existing && !existing.postedAt) {
          if (!isFreshForDiscord(existing.publishedAt, this.liveSince, adapter.name)) {
            await prisma.posting.update({
              where: { dedupHash: hash },
              data: { postedAt: new Date() },
            });
            continue;
          }
          const atsPostedAt = await resolveAtsPublishedAt(raw.url);
          await this.onNewPosting({
            title: raw.title,
            company: raw.company,
            location: raw.location ?? null,
            url: raw.url,
            sourceName: adapter.name,
            roleFamily: roleFamilies,
            roleTitles,
            level,
            postedAt: atsPostedAt ?? existing.publishedAt ?? undefined,
          }, hash);
          ingested++;
        }
      }
    } catch (err) {
      lastError = (err as Error).message;
      this.onError(adapter.name, err as Error);
    } finally {
      try {
        await prisma.source.upsert({
          where: { name: adapter.name },
          create: {
            name: adapter.name,
            lastRunAt: new Date(),
            ingestedCount: ingested,
            droppedNonIntern,
            droppedUnclassified,
            droppedNonUS,
            droppedDuplicate,
            lastError,
            pollIntervalSec: adapter.pollIntervalSec,
          },
          update: {
            lastRunAt: new Date(),
            ingestedCount: { increment: ingested },
            droppedNonIntern: { increment: droppedNonIntern },
            droppedUnclassified: { increment: droppedUnclassified },
            droppedNonUS: { increment: droppedNonUS },
            droppedDuplicate: { increment: droppedDuplicate },
            lastError,
          },
        });
        if (!lastError && this.afterAdapter) {
          try {
            await this.afterAdapter(adapter);
          } catch (err) {
            console.error(`[${adapter.name}] cleanup failed:`, (err as Error).message);
          }
        }
      } finally {
        this.inFlight.delete(adapter.name);
      }
    }
  }
}
