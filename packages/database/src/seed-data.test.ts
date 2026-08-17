import { describe, expect, it } from "vitest";

import { createDemoSeedData } from "./seed-data.js";

const fixedNow = new Date("2026-08-17T18:00:00.000Z");

function ids(records: readonly Record<string, unknown>[]): string[] {
  return records.map((record) => String(record["id"]));
}

describe("demo seed data", () => {
  it("provides the complete deterministic credential-free product fixture", () => {
    const first = createDemoSeedData(fixedNow);
    const second = createDemoSeedData(fixedNow);

    expect(second).toEqual(first);
    expect(first.brands).toHaveLength(3);
    expect(first.accounts).toHaveLength(6);
    expect(first.platformPosts).toHaveLength(20);
    expect(first.comments).toHaveLength(200);
    expect(first.publishingJobs).toHaveLength(23);
    expect(first.publishingTargets).toHaveLength(23);
    expect(first.analyticsSnapshots).toHaveLength(60);
    expect(first.moderationActions).toHaveLength(25);
  });

  it("keeps deterministic primary IDs unique and all records explicitly mock", () => {
    const data = createDemoSeedData(fixedNow);
    const recordGroups = [
      data.brands,
      data.accounts,
      data.capabilities,
      data.contentItems,
      data.contentVariants,
      data.publishingJobs,
      data.publishingTargets,
      data.platformPosts,
      data.commentThreads,
      data.comments,
      data.aiAnalyses,
      data.moderationActions,
      data.metricDefinitions,
      data.analyticsSnapshots,
      data.notifications,
    ];
    const allIds = recordGroups.flatMap(ids);

    expect(new Set(allIds).size).toBe(allIds.length);
    expect(JSON.stringify(data)).toContain("mock");
    expect(JSON.stringify(data)).not.toMatch(
      /accessToken|refreshToken|password/i,
    );
  });

  it("links comments, analyses and moderation items only to generated parents", () => {
    const data = createDemoSeedData(fixedNow);
    const postIds = new Set(ids(data.platformPosts));
    const commentIds = new Set(ids(data.comments));
    const analysisIds = new Set(ids(data.aiAnalyses));

    for (const comment of data.comments) {
      expect(postIds.has(String(comment["platformPostRecordId"]))).toBe(true);
    }
    for (const analysis of data.aiAnalyses) {
      expect(commentIds.has(String(analysis["commentId"]))).toBe(true);
    }
    for (const action of data.moderationActions) {
      expect(commentIds.has(String(action["commentId"]))).toBe(true);
      expect(analysisIds.has(String(action["aiAnalysisId"]))).toBe(true);
    }
  });
});
