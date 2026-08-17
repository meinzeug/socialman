import { describe, expect, it } from "vitest";

import { checkReadiness, type ReadinessProbe } from "./readiness.js";

describe("checkReadiness", () => {
  it("fails readiness when a critical dependency is down", async () => {
    const probes: readonly ReadinessProbe[] = [
      {
        name: "database",
        critical: true,
        check: () => Promise.resolve(),
      },
      {
        name: "redis",
        critical: true,
        check: () =>
          Promise.reject(new Error("redis://user:secret@host must not escape")),
      },
    ];

    const result = await checkReadiness(probes, 100);
    expect(result.ready).toBe(false);
    expect(result.checks).toEqual([
      expect.objectContaining({ name: "database", status: "UP" }),
      expect.objectContaining({ name: "redis", status: "DOWN" }),
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("does not fail global readiness for an optional platform probe", async () => {
    const result = await checkReadiness(
      [
        {
          name: "youtube",
          critical: false,
          check: () => Promise.reject(new Error("Provider unavailable")),
        },
      ],
      100,
    );

    expect(result.ready).toBe(true);
    expect(result.checks[0]?.status).toBe("DOWN");
  });

  it("aborts and marks a timed-out probe down", async () => {
    let aborted = false;
    const result = await checkReadiness(
      [
        {
          name: "storage",
          critical: true,
          check: async (signal) => {
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => {
                aborted = true;
                resolve();
              });
            });
          },
        },
      ],
      10,
    );

    expect(result.ready).toBe(false);
    expect(aborted).toBe(true);
  });
});
