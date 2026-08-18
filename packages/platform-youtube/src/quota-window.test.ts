import { describe, expect, it } from "vitest";

import { nextPacificMidnight } from "./quota-window.js";

describe("nextPacificMidnight", () => {
  it.each([
    ["2026-08-18T12:00:00.000Z", "2026-08-19T07:00:00.000Z"],
    ["2026-01-18T12:00:00.000Z", "2026-01-19T08:00:00.000Z"],
    ["2026-03-08T07:30:00.000Z", "2026-03-08T08:00:00.000Z"],
    ["2026-03-08T10:30:00.000Z", "2026-03-09T07:00:00.000Z"],
    ["2026-11-01T09:30:00.000Z", "2026-11-02T08:00:00.000Z"],
  ])("maps %s to %s across Pacific DST", (input, expected) => {
    expect(nextPacificMidnight(new Date(input)).toISOString()).toBe(expected);
  });
});
