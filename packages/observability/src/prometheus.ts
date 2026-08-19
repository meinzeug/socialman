const DURATION_BUCKETS_SECONDS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
] as const;

interface HttpSeries {
  readonly method: string;
  readonly route: string;
  readonly statusCode: string;
  count: number;
  sumSeconds: number;
  readonly buckets: number[];
}

function escapeLabel(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll('"', '\\"');
}

function labels(series: HttpSeries): string {
  return `method="${escapeLabel(series.method)}",route="${escapeLabel(series.route)}",status_code="${escapeLabel(series.statusCode)}"`;
}

export class PrometheusMetrics {
  private readonly startedAtSeconds = Date.now() / 1_000;
  private readonly http = new Map<string, HttpSeries>();
  private inFlight = 0;

  public requestStarted(): bigint {
    this.inFlight += 1;
    return process.hrtime.bigint();
  }

  public requestCompleted(
    startedAt: bigint,
    method: string,
    route: string,
    statusCode: number,
  ): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    const durationSeconds =
      Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
    const normalizedMethod = method.toUpperCase().slice(0, 16);
    const normalizedRoute = route.slice(0, 256);
    const normalizedStatus = String(statusCode);
    const key = JSON.stringify([
      normalizedMethod,
      normalizedRoute,
      normalizedStatus,
    ]);
    const series = this.http.get(key) ?? {
      method: normalizedMethod,
      route: normalizedRoute,
      statusCode: normalizedStatus,
      count: 0,
      sumSeconds: 0,
      buckets: DURATION_BUCKETS_SECONDS.map(() => 0),
    };
    series.count += 1;
    series.sumSeconds += durationSeconds;
    for (const [index, upperBound] of DURATION_BUCKETS_SECONDS.entries()) {
      if (durationSeconds <= upperBound) {
        series.buckets[index] = (series.buckets[index] ?? 0) + 1;
      }
    }
    this.http.set(key, series);
  }

  public render(): string {
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const lines = [
      "# HELP social_man_process_start_time_seconds Start time of the API process.",
      "# TYPE social_man_process_start_time_seconds gauge",
      `social_man_process_start_time_seconds ${String(this.startedAtSeconds)}`,
      "# HELP social_man_process_uptime_seconds API process uptime.",
      "# TYPE social_man_process_uptime_seconds gauge",
      `social_man_process_uptime_seconds ${String(process.uptime())}`,
      "# HELP social_man_process_resident_memory_bytes Resident memory used by the API process.",
      "# TYPE social_man_process_resident_memory_bytes gauge",
      `social_man_process_resident_memory_bytes ${String(memory.rss)}`,
      "# HELP social_man_process_heap_used_bytes JavaScript heap used by the API process.",
      "# TYPE social_man_process_heap_used_bytes gauge",
      `social_man_process_heap_used_bytes ${String(memory.heapUsed)}`,
      "# HELP social_man_process_cpu_seconds_total CPU time used by the API process.",
      "# TYPE social_man_process_cpu_seconds_total counter",
      `social_man_process_cpu_seconds_total{mode="user"} ${String(cpu.user / 1_000_000)}`,
      `social_man_process_cpu_seconds_total{mode="system"} ${String(cpu.system / 1_000_000)}`,
      "# HELP social_man_http_requests_in_flight Current API requests in flight.",
      "# TYPE social_man_http_requests_in_flight gauge",
      `social_man_http_requests_in_flight ${String(this.inFlight)}`,
      "# HELP social_man_http_requests_total Completed API requests.",
      "# TYPE social_man_http_requests_total counter",
      "# HELP social_man_http_request_duration_seconds API request duration by registered route.",
      "# TYPE social_man_http_request_duration_seconds histogram",
    ];
    for (const series of [...this.http.values()].sort((left, right) =>
      labels(left).localeCompare(labels(right)),
    )) {
      const seriesLabels = labels(series);
      lines.push(
        `social_man_http_requests_total{${seriesLabels}} ${String(series.count)}`,
      );
      for (const [index, upperBound] of DURATION_BUCKETS_SECONDS.entries()) {
        lines.push(
          `social_man_http_request_duration_seconds_bucket{${seriesLabels},le="${String(upperBound)}"} ${String(series.buckets[index] ?? 0)}`,
        );
      }
      lines.push(
        `social_man_http_request_duration_seconds_bucket{${seriesLabels},le="+Inf"} ${String(series.count)}`,
        `social_man_http_request_duration_seconds_sum{${seriesLabels}} ${String(series.sumSeconds)}`,
        `social_man_http_request_duration_seconds_count{${seriesLabels}} ${String(series.count)}`,
      );
    }
    return `${lines.join("\n")}\n`;
  }
}
