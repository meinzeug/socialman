import { describe, expect, it } from "vitest";

import { PrometheusMetrics } from "./prometheus.js";

describe("PrometheusMetrics", () => {
  it("renders bounded route metrics without tenant labels", () => {
    const metrics = new PrometheusMetrics();
    const startedAt = metrics.requestStarted();
    metrics.requestCompleted(
      startedAt,
      "get",
      "/api/v1/workspaces/:workspaceId/dashboard",
      200,
    );

    const rendered = metrics.render();
    expect(rendered).toContain("social_man_http_requests_total{");
    expect(rendered).toContain('method="GET"');
    expect(rendered).toContain(
      'route="/api/v1/workspaces/:workspaceId/dashboard"',
    );
    expect(rendered).toContain('status_code="200"');
    expect(rendered).not.toContain("workspace_id=");
  });
});
