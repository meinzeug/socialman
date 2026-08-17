import { describe, expect, it } from "vitest";

import { assertDemoSeedAllowed } from "./seed-policy.js";

describe("demo seed policy", () => {
  it("requires an explicit non-production demo environment", () => {
    expect(() =>
      assertDemoSeedAllowed({ NODE_ENV: "development", DEMO_MODE: "true" }),
    ).not.toThrow();
    expect(() =>
      assertDemoSeedAllowed({ NODE_ENV: "development", DEMO_MODE: "false" }),
    ).toThrow("DEMO_MODE=true");
    expect(() =>
      assertDemoSeedAllowed({ NODE_ENV: "production", DEMO_MODE: "true" }),
    ).toThrow("prohibited in production");
  });
});
