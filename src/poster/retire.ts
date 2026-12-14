import type { Client, TextChannel } from "discord.js";
import { prisma } from "@/db/client";
import {
  canonicalAtsJobKey,
  canonicalizeCompanyForHash,
  greenhouseJobId,
  icimsJobKey,
} from "@/lib/normalize";
import type { SourceAdapter, SourceName } from "@/lib/types";

export interface GreenhousePostingRow {
  dedupHash: string;
  title: string;
  company: string;
  url: string;
  sourceName: string;
  externalId?: string;
  firstSeenAt: Date;
  channelIds: string | null;
}

export type RetirePostingRow = GreenhousePostingRow;

export function greenhouseBoardFor(company: string, url: string, boards: Iterable<string>): string | null {
  const boardList = [...boards];
  const fromUrl = url.match(/greenhouse\.io\/([^/?#]+)\/jobs\/\d+/i);
  if (fromUrl) {
    const slug = fromUrl[1].toLowerCase();
    const match = boardList.find((board) => board.toLowerCase() === slug);
    if (match) return match;
  }
  const companyKey = canonicalizeCompanyForHash(company);
  return (
    boardList.find(
      (board) => board.toLowerCase() === companyKey || canonicalizeCompanyForHash(board) === companyKey
    ) ?? null
  );
}

export function chooseGreenhouseKeeper<T extends { sourceName: string; title: string; firstSeenAt: Date }>(
  rows: T[],
  preferredSource: SourceName = "greenhouse"
): T {
  return [...rows].sort((a, b) => {
    const source = Number(a.sourceName !== preferredSource) - Number(b.sourceName !== preferredSource);
    if (source !== 0) return source;
    if (a.title.length !== b.title.length) return b.title.length - a.title.length;
    return a.firstSeenAt.getTime() - b.firstSeenAt.getTime();
  })[0];
}

/** Closed Greenhouse reqs, plus extra copies of a req that is still open. */
export function greenhousePostingsToDrop(
  postings: GreenhousePostingRow[],
  liveBoards: ReadonlyMap<string, ReadonlySet<string>>
): GreenhousePostingRow[] {
  const drop: GreenhousePostingRow[] = [];
  const openById = new Map<string, GreenhousePostingRow[]>();
  for (const posting of postings) {
    const id = greenhouseJobId(posting.url);
    if (!id) continue;
    const board = greenhouseBoardFor(posting.company, posting.url, liveBoards.keys());
    const live = board ? liveBoards.get(board) : undefined;
    if (live && live.size > 0 && !live.has(id)) {
      drop.push(posting);
      continue;
    }
    const group = openById.get(id) ?? [];
    group.push(posting);
    openById.set(id, group);
  }
  for (const group of openById.values()) {
    if (group.length < 2) continue;
    const keep = chooseGreenhouseKeeper(group, "greenhouse");
    for (const row of group) {
      if (row.dedupHash !== keep.dedupHash) drop.push(row);
    }
  }
  return drop;
}

function findMatchingBoard(company: string, slugFromUrl: string | null, boards: Iterable<string>): string | null {
  const boardList = [...boards];
  if (slugFromUrl) {
    const lower = slugFromUrl.toLowerCase();
    const exact = boardList.find((b) => b.toLowerCase() === lower);
    if (exact) return exact;
  }
  const companyKey = canonicalizeCompanyForHash(company);
  return (
    boardList.find(
      (board) => board.toLowerCase() === companyKey || canonicalizeCompanyForHash(board) === companyKey
    ) ?? null
  );
}

/** Closed jobs (and extra copies of an open job) for Ashby, Lever, Workday, iCIMS, or Greenhouse. */
export function atsPostingsToDrop(
  sourceName: SourceName,
  postings: RetirePostingRow[],
  liveBoards: ReadonlyMap<string, ReadonlySet<string>>
): RetirePostingRow[] {
  if (liveBoards.size === 0) return [];
  if (sourceName === "greenhouse") {
    return greenhousePostingsToDrop(postings, liveBoards);
  }

  const drop: RetirePostingRow[] = [];
  const openByKey = new Map<string, RetirePostingRow[]>();

  for (const posting of postings) {
    if (sourceName === "ashby") {
      const match = posting.url.match(/ashbyhq\.com\/([^/?#]+)\/([0-9a-f-]{8,})/i);
      const slug = match ? match[1].toLowerCase() : null;
      const id = match
        ? match[2].toLowerCase()
        : posting.sourceName === "ashby" && posting.externalId
          ? posting.externalId.toLowerCase()
          : null;
      if (!id) continue;
      const board = findMatchingBoard(posting.company, slug, liveBoards.keys());
      const live = board ? liveBoards.get(board) : undefined;
      if (live && live.size > 0 && !live.has(id)) {
        drop.push(posting);
        continue;
      }
      if (board) {
        const key = `${board}:${id}`;
        const group = openByKey.get(key) ?? [];
        group.push(posting);
        openByKey.set(key, group);
      }
    } else if (sourceName === "lever") {
      const match = posting.url.match(/lever\.co\/([^/?#]+)\/([0-9a-f-]{8,})/i);
      const slug = match ? match[1].toLowerCase() : null;
      const id = match
        ? match[2].toLowerCase()
        : posting.sourceName === "lever" && posting.externalId
          ? posting.externalId.toLowerCase()
          : null;
      if (!id) continue;
      const board = findMatchingBoard(posting.company, slug, liveBoards.keys());
      const live = board ? liveBoards.get(board) : undefined;
      if (live && live.size > 0 && !live.has(id)) {
        drop.push(posting);
        continue;
      }
      if (board) {
        const key = `${board}:${id}`;
        const group = openByKey.get(key) ?? [];
        group.push(posting);
        openByKey.set(key, group);
      }
    } else if (sourceName === "workday") {
      if (posting.sourceName !== "workday" && !/myworkdayjobs\.com\//i.test(posting.url)) continue;
      const board = findMatchingBoard(posting.company, null, liveBoards.keys());
      const live = board ? liveBoards.get(board) : undefined;
      if (!live || live.size === 0) continue;
      const atsKey = canonicalAtsJobKey(posting.url);
      const extId = posting.externalId;
      const isLive = Boolean((extId && live.has(extId)) || (atsKey && live.has(atsKey)));
      if (!isLive) {
        drop.push(posting);
      }
    } else if (sourceName === "icims") {
      const parsed = icimsJobKey(posting.url);
      const id = parsed?.id ?? (posting.sourceName === "icims" ? posting.externalId : undefined);
      if (!id) continue;
      const board = findMatchingBoard(posting.company, null, liveBoards.keys());
      const live = board ? liveBoards.get(board) : undefined;
      if (live && live.size > 0 && !live.has(id)) {
        drop.push(posting);
      }
    }
  }

  for (const group of openByKey.values()) {
    if (group.length < 2) continue;
    const keep = chooseGreenhouseKeeper(group, sourceName);
    for (const row of group) {
      if (row.dedupHash !== keep.dedupHash) drop.push(row);
    }
  }

  return drop;
}

function githubOriginalUrlFromExternalId(externalId?: string): string | null {
  if (!externalId) return null;
  const first = externalId.indexOf("#");
  if (first === -1) return null;
  const second = externalId.indexOf("#", first + 1);
  if (second === -1) return null;
  return externalId.slice(second + 1) || null;
}

/** GitHub README postings whose URL (or canonical ATS key) was marked closed (🔒/🚫). */
export function githubClosedPostingsToDrop(
  postings: RetirePostingRow[],
  closedUrls: ReadonlySet<string>
): RetirePostingRow[] {
  if (closedUrls.size === 0) return [];
  const closedKeys = new Set<string>();
  for (const url of closedUrls) {
    const key = canonicalAtsJobKey(url);
    if (key) closedKeys.add(key);
  }
  return postings.filter((posting) => {
    if (posting.sourceName !== "github") return false;
    if (closedUrls.has(posting.url)) return true;
    const origUrl = githubOriginalUrlFromExternalId(posting.externalId);
    if (origUrl && closedUrls.has(origUrl)) return true;
    const key = canonicalAtsJobKey(posting.url);
    return Boolean(key && closedKeys.has(key));
  });
}

function storedChannelIds(posting: RetirePostingRow): string[] {
  try {
    const value = posting.channelIds ? (JSON.parse(posting.channelIds) as unknown) : [];
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function normTitle(title: string | null | undefined): string {
  return (title ?? "").replace(/\s+/g, " ").trim();
}

function embedMatches(
  embed: { title?: string | null; url?: string | null },
  posting: RetirePostingRow
): boolean {
  if (embed.url && embed.url === posting.url) {
    return !embed.title || normTitle(embed.title) === normTitle(posting.title);
  }
  const postingKey = canonicalAtsJobKey(posting.url);
  if (postingKey && embed.url && canonicalAtsJobKey(embed.url) === postingKey) {
    return !embed.title || normTitle(embed.title) === normTitle(posting.title);
  }
  return false;
}

async function deleteMatchesInChannel(
  client: Client,
  channel: TextChannel,
  postings: RetirePostingRow[],
  keepers: RetirePostingRow[] = []
): Promise<number> {
  let deleted = 0;
  let before: string | undefined;
  const protectedKeepers = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    for (const message of batch.values()) {
      if (client.user && message.author.id !== client.user.id) continue;
      const embed = message.embeds[0];
      if (!embed) continue;
      if (!postings.some((posting) => embedMatches(embed, posting))) continue;
      const matchingKeeper = keepers.find(
        (keeper) => !protectedKeepers.has(keeper.dedupHash) && embedMatches(embed, keeper)
      );
      if (matchingKeeper) {
        protectedKeepers.add(matchingKeeper.dedupHash);
        continue;
      }
      await message.delete();
      deleted++;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    const oldest = batch.last();
    before = oldest?.id;
    if (batch.size < 100 || !before) break;
  }
  return deleted;
}

async function deletePostingMessages(
  client: Client,
  channelIds: string[],
  postings: RetirePostingRow[],
  keepersByChannel: ReadonlyMap<string, RetirePostingRow[]>
): Promise<void> {
  for (const channelId of channelIds) {
    try {
      const fetched = await client.channels.fetch(channelId);
      if (!fetched?.isTextBased() || !("messages" in fetched)) continue;
      const keepers = keepersByChannel.get(channelId) ?? [];
      const removed = await deleteMatchesInChannel(client, fetched as TextChannel, postings, keepers);
      if (removed > 0) console.log(`Deleted ${removed} closed or duplicate job message(s) in ${channelId}`);
    } catch (err) {
      console.error(`Could not scan channel ${channelId}:`, (err as Error).message);
    }
  }
}

async function removePostings(
  client: Client,
  drop: RetirePostingRow[],
  label: string,
  allPostings: RetirePostingRow[] = []
): Promise<number> {
  if (drop.length === 0) return 0;

  const dropHashes = new Set(drop.map((row) => row.dedupHash));
  const keepers = allPostings.filter((row) => !dropHashes.has(row.dedupHash));

  const deliveries = await prisma.postingDelivery.findMany({
    where: { dedupHash: { in: drop.map((row) => row.dedupHash) } },
    select: { dedupHash: true, channelId: true },
  });
  const channelsByHash = new Map<string, string[]>();
  for (const delivery of deliveries) {
    const list = channelsByHash.get(delivery.dedupHash) ?? [];
    list.push(delivery.channelId);
    channelsByHash.set(delivery.dedupHash, list);
  }
  const channelIds = [
    ...new Set(
      drop.flatMap((posting) => [...storedChannelIds(posting), ...(channelsByHash.get(posting.dedupHash) ?? [])])
    ),
  ];

  const keepersByChannel = new Map<string, RetirePostingRow[]>();
  if (channelIds.length > 0 && keepers.length > 0) {
    const keeperByHash = new Map(keepers.map((k) => [k.dedupHash, k]));
    const keeperDeliveries = await prisma.postingDelivery.findMany({
      where: {
        dedupHash: { in: keepers.map((k) => k.dedupHash) },
        channelId: { in: channelIds },
      },
      select: { dedupHash: true, channelId: true },
    });
    const added = new Set<string>();
    const addKeeper = (channelId: string, keeper: RetirePostingRow) => {
      const key = `${channelId}:${keeper.dedupHash}`;
      if (added.has(key)) return;
      added.add(key);
      const list = keepersByChannel.get(channelId) ?? [];
      list.push(keeper);
      keepersByChannel.set(channelId, list);
    };
    for (const del of keeperDeliveries) {
      const keeper = keeperByHash.get(del.dedupHash);
      if (keeper) addKeeper(del.channelId, keeper);
    }
    for (const keeper of keepers) {
      for (const ch of storedChannelIds(keeper)) {
        if (channelIds.includes(ch)) addKeeper(ch, keeper);
      }
    }
  }

  await deletePostingMessages(client, channelIds, drop, keepersByChannel);

  const hashes = drop.map((row) => row.dedupHash);
  await prisma.postingDelivery.deleteMany({ where: { dedupHash: { in: hashes } } });
  await prisma.postingClaim.deleteMany({ where: { dedupHash: { in: hashes } } });
  await prisma.posting.deleteMany({ where: { dedupHash: { in: hashes } } });
  console.log(`Removed ${drop.length} closed or duplicate ${label} posting${drop.length === 1 ? "" : "s"}`);
  return drop.length;
}

/** Drop Greenhouse jobs that left the board, and extra copies of one requisition. */
export async function retireGreenhousePostings(
  client: Client,
  liveBoards: ReadonlyMap<string, ReadonlySet<string>> | undefined
): Promise<number> {
  if (!liveBoards || liveBoards.size === 0) return 0;
  const postings = await prisma.posting.findMany({
    select: {
      dedupHash: true,
      title: true,
      company: true,
      url: true,
      sourceName: true,
      externalId: true,
      firstSeenAt: true,
      channelIds: true,
    },
  });
  const drop = greenhousePostingsToDrop(postings, liveBoards);
  return removePostings(client, drop, "Greenhouse", postings);
}

/** Retire closed/duplicate postings for any ATS adapter or GitHub README list after a successful poll. */
export async function retireAdapterPostings(client: Client, adapter: SourceAdapter): Promise<number> {
  if (adapter.name === "greenhouse") {
    return retireGreenhousePostings(client, adapter.liveJobIdsByBoard);
  }

  const hasLiveBoards = Boolean(adapter.liveJobIdsByBoard && adapter.liveJobIdsByBoard.size > 0);
  const hasClosedUrls = Boolean(adapter.closedUrls && adapter.closedUrls.size > 0);
  if (!hasLiveBoards && !hasClosedUrls) return 0;

  const postings = await prisma.posting.findMany({
    select: {
      dedupHash: true,
      title: true,
      company: true,
      url: true,
      sourceName: true,
      externalId: true,
      firstSeenAt: true,
      channelIds: true,
    },
  });

  const drop = hasLiveBoards
    ? atsPostingsToDrop(adapter.name, postings, adapter.liveJobIdsByBoard!)
    : githubClosedPostingsToDrop(postings, adapter.closedUrls!);

  return removePostings(client, drop, adapter.name, postings);
}
