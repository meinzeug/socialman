import { performance } from "node:perf_hooks";

export interface ReadinessProbe {
  readonly name: string;
  readonly critical: boolean;
  check(signal: AbortSignal): Promise<void>;
}

export interface ReadinessCheckResult {
  readonly name: string;
  readonly critical: boolean;
  readonly status: "UP" | "DOWN";
  readonly durationMs: number;
}

export interface ReadinessResult {
  readonly ready: boolean;
  readonly checks: readonly ReadinessCheckResult[];
}

async function runProbe(
  probe: ReadinessProbe,
  timeoutMs: number,
): Promise<ReadinessCheckResult> {
  const controller = new AbortController();
  const startedAt = performance.now();
  let timeout: NodeJS.Timeout | undefined;

  try {
    await Promise.race([
      probe.check(controller.signal),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error("Readiness probe timed out"));
        }, timeoutMs);
        timeout.unref();
      }),
    ]);

    return {
      name: probe.name,
      critical: probe.critical,
      status: "UP",
      durationMs: Math.round(performance.now() - startedAt),
    };
  } catch {
    return {
      name: probe.name,
      critical: probe.critical,
      status: "DOWN",
      durationMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

export async function checkReadiness(
  probes: readonly ReadinessProbe[],
  timeoutMs: number,
): Promise<ReadinessResult> {
  const checks = await Promise.all(
    probes.map((probe) => runProbe(probe, timeoutMs)),
  );
  return {
    ready: checks.every((check) => !check.critical || check.status === "UP"),
    checks,
  };
}
