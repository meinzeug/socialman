export function assertDemoSeedAllowed(
  environment: Readonly<Record<string, string | undefined>>,
): void {
  if (environment["NODE_ENV"] === "production") {
    throw new Error("Demo seed is prohibited in production");
  }
  if (environment["DEMO_MODE"] !== "true") {
    throw new Error("Demo seed requires DEMO_MODE=true");
  }
}
