import { describe, expect, it } from "vitest";
import {
  atsPostingsToDrop,
  githubClosedPostingsToDrop,
  greenhouseBoardFor,
  greenhousePostingsToDrop,
  type GreenhousePostingRow,
} from "@/poster/retire";

function row(overrides: Partial<GreenhousePostingRow> & Pick<GreenhousePostingRow, "dedupHash" | "url">): GreenhousePostingRow {
  return {
    title: "Machine Learning Intern",
    company: "Pinterest",
    sourceName: "github",
    firstSeenAt: new Date("2026-10-01T00:00:00Z"),
    channelIds: null,
    ...overrides,
  };
}

const live = new Map<string, Set<string>>([["pinterest", new Set(["8140140"])]]);

describe("greenhousePostingsToDrop", () => {
  it("drops a Greenhouse job that left the board and the shortened GitHub copy of a live job", () => {
    const fall = row({
      dedupHash: "fall",
      title: "PhD Machine Learning Internship 2027 (USA) *Fall",
      url: "https://www.pinterestcareers.com/jobs/?gh_jid=8140150",
      sourceName: "greenhouse",
    });
    const greenhouse = row({
      dedupHash: "gh",
      title: "PhD Machine Learning Internship 2027 (USA)",
      url: "https://www.pinterestcareers.com/jobs/?gh_jid=8140140",
      sourceName: "greenhouse",
      firstSeenAt: new Date("2026-10-01T17:01:32Z"),
    });
    const github = row({
      dedupHash: "readme",
      title: "Machine Learning Intern 🎓",
      company: "🔥 Pinterest",
      url: "https://www.pinterestcareers.com/jobs/?gh_jid=8140140&utm_source=Simplify&ref=Simplify",
    });

    const drop = greenhousePostingsToDrop([fall, greenhouse, github], live);
    expect(drop.map((posting) => posting.dedupHash).sort()).toEqual(["fall", "readme"]);
  });

  it("keeps a live Greenhouse job that has no duplicate", () => {
    const greenhouse = row({
      dedupHash: "gh",
      url: "https://www.pinterestcareers.com/jobs/?gh_jid=8140140",
      sourceName: "greenhouse",
    });
    expect(greenhousePostingsToDrop([greenhouse], live)).toEqual([]);
  });

  it("does not close a board whose fetch failed", () => {
    const anduril = row({
      dedupHash: "anduril",
      company: "Anduril",
      title: "Software Intern",
      sourceName: "greenhouse",
      url: "https://boards.greenhouse.io/andurilindustries/jobs/789",
    });
    expect(greenhouseBoardFor("Anduril", anduril.url, ["pinterest"])).toBeNull();
    expect(greenhousePostingsToDrop([anduril], live)).toEqual([]);
  });
});

describe("atsPostingsToDrop", () => {
  it("drops closed Ashby jobs and keeps open ones, ignoring failed boards", () => {
    const liveAshby = new Map<string, Set<string>>([
      ["snowflake", new Set(["e194759e-3a20-47c9-868d-f47179613897"])],
    ]);
    const open = row({
      dedupHash: "open-ashby",
      company: "Snowflake",
      sourceName: "ashby",
      externalId: "e194759e-3a20-47c9-868d-f47179613897",
      url: "https://jobs.ashbyhq.com/snowflake/e194759e-3a20-47c9-868d-f47179613897",
    });
    const closed = row({
      dedupHash: "closed-ashby",
      company: "Snowflake",
      sourceName: "ashby",
      externalId: "0223923d-4f0f-44e6-9649-0d1a9eda950d",
      url: "https://jobs.ashbyhq.com/snowflake/0223923d-4f0f-44e6-9649-0d1a9eda950d",
    });
    const failedBoard = row({
      dedupHash: "failed-board",
      company: "Notion",
      sourceName: "ashby",
      externalId: "11111111-1111-1111-1111-111111111111",
      url: "https://jobs.ashbyhq.com/notion/11111111-1111-1111-1111-111111111111",
    });

    const drop = atsPostingsToDrop("ashby", [open, closed, failedBoard], liveAshby);
    expect(drop.map((p) => p.dedupHash)).toEqual(["closed-ashby"]);
  });

  it("drops closed Lever jobs", () => {
    const liveLever = new Map<string, Set<string>>([
      ["palantir", new Set(["f277bc52-1dd6-4447-ac3b-a6127e625ec7"])],
    ]);
    const open = row({
      dedupHash: "open-lever",
      company: "Palantir",
      sourceName: "lever",
      url: "https://jobs.lever.co/palantir/f277bc52-1dd6-4447-ac3b-a6127e625ec7",
    });
    const closed = row({
      dedupHash: "closed-lever",
      company: "Palantir",
      sourceName: "lever",
      url: "https://jobs.lever.co/palantir/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    });

    const drop = atsPostingsToDrop("lever", [open, closed], liveLever);
    expect(drop.map((p) => p.dedupHash)).toEqual(["closed-lever"]);
  });

  it("drops closed Workday and iCIMS jobs when board fetch succeeded", () => {
    const liveWorkday = new Map<string, Set<string>>([
      ["NVIDIA", new Set(["JR12345", "workday:nvidia:jr12345"])],
    ]);
    const wdOpen = row({
      dedupHash: "wd-open",
      company: "NVIDIA",
      sourceName: "workday",
      externalId: "JR12345",
      url: "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Intern_JR12345",
    });
    const wdClosed = row({
      dedupHash: "wd-closed",
      company: "NVIDIA",
      sourceName: "workday",
      externalId: "JR99999",
      url: "https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Intern_JR99999",
    });
    expect(atsPostingsToDrop("workday", [wdOpen, wdClosed], liveWorkday).map((p) => p.dedupHash)).toEqual([
      "wd-closed",
    ]);

    const liveIcims = new Map<string, Set<string>>([["Kimley-Horn", new Set(["12880"])]]);
    const icOpen = row({
      dedupHash: "ic-open",
      company: "Kimley-Horn",
      sourceName: "icims",
      externalId: "12880",
      url: "https://careers-kimley-horn.icims.com/jobs/12880/intern/job",
    });
    const icClosed = row({
      dedupHash: "ic-closed",
      company: "Kimley-Horn",
      sourceName: "icims",
      externalId: "99999",
      url: "https://careers-kimley-horn.icims.com/jobs/99999/intern/job",
    });
    expect(atsPostingsToDrop("icims", [icOpen, icClosed], liveIcims).map((p) => p.dedupHash)).toEqual([
      "ic-closed",
    ]);
  });
});

describe("githubClosedPostingsToDrop", () => {
  it("drops postings whose exact URL or canonical ATS key is marked closed", () => {
    const closedUrls = new Set([
      "https://jobs.ashbyhq.com/closedco/11111111-2222-3333-4444-555555555555?utm_source=Simplify",
      "https://example.com/exact-closed",
    ]);
    const matchedByAts = row({
      dedupHash: "by-ats",
      url: "https://jobs.ashbyhq.com/closedco/11111111-2222-3333-4444-555555555555",
    });
    const matchedExact = row({
      dedupHash: "exact",
      url: "https://example.com/exact-closed",
    });
    const stillOpen = row({
      dedupHash: "open",
      url: "https://example.com/still-open",
    });

    const drop = githubClosedPostingsToDrop([matchedByAts, matchedExact, stillOpen], closedUrls);
    expect(drop.map((p) => p.dedupHash)).toEqual(["by-ats", "exact"]);
  });

  it("retires a resolved shortlink listing when the original shortlink is marked closed", () => {
    const closedUrls = new Set(["https://go.vansh.nyc/1JE?s=y"]);
    const resolvedShortlink = row({
      dedupHash: "shortlink-resolved",
      sourceName: "github",
      externalId: "vanshb03/Summer2027-Internships#README.md#https://go.vansh.nyc/1JE?s=y",
      url: "https://jobs.ashbyhq.com/coderabbit/c30ab34a-98f3-4c41-b4ba-179bdbab32c9",
    });

    const drop = githubClosedPostingsToDrop([resolvedShortlink], closedUrls);
    expect(drop.map((p) => p.dedupHash)).toEqual(["shortlink-resolved"]);
  });

  it("does not retire postings sourced directly from an employer ATS", () => {
    const closedUrls = new Set(["https://jobs.ashbyhq.com/snowflake/11111111-2222-3333-4444-555555555555"]);
    const atsPosting = row({
      dedupHash: "ats-owned",
      sourceName: "ashby",
      url: "https://jobs.ashbyhq.com/snowflake/11111111-2222-3333-4444-555555555555",
    });

    expect(githubClosedPostingsToDrop([atsPosting], closedUrls)).toEqual([]);
  });
});
