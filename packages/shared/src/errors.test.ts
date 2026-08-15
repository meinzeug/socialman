import { describe, expect, it } from "vitest";

import { DomainError, toPublicError } from "./errors.js";

describe("DomainError", () => {
  it("exposes only safe public fields", () => {
    const error = new DomainError("AUTH_ERROR", "Reauthorization required", {
      cause: new Error("access_token=secret"),
      details: { providerRequestId: "provider-123" },
    });

    expect(toPublicError(error, "request-123")).toEqual({
      code: "AUTH_ERROR",
      message: "Reauthorization required",
      requestId: "request-123",
      retryable: false,
    });
    expect(JSON.stringify(toPublicError(error, "request-123"))).not.toContain(
      "secret",
    );
  });
});
