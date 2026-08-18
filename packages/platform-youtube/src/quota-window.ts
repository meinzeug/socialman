const PACIFIC_TIME_ZONE = "America/Los_Angeles";
const pacificParts = new Intl.DateTimeFormat("en-CA-u-hc-h23", {
  timeZone: PACIFIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function parts(at: Date): DateParts {
  const values = new Map(
    pacificParts
      .formatToParts(at)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );
  const value = (key: keyof DateParts): number => {
    const result = values.get(key);
    if (result === undefined || !Number.isInteger(result)) {
      throw new Error("Pacific quota window could not be calculated");
    }
    return result;
  };
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

function asUtc(value: DateParts): number {
  return Date.UTC(
    value.year,
    value.month - 1,
    value.day,
    value.hour,
    value.minute,
    value.second,
  );
}

function midnight(year: number, month: number, day: number): Date {
  const target: DateParts = {
    year,
    month,
    day,
    hour: 0,
    minute: 0,
    second: 0,
  };
  let candidate = new Date(asUtc(target) + 8 * 60 * 60 * 1_000);
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const difference = asUtc(target) - asUtc(parts(candidate));
    if (difference === 0) return candidate;
    candidate = new Date(candidate.getTime() + difference);
  }
  throw new Error("Pacific quota reset could not be resolved");
}

export function pacificDailyQuotaWindow(at: Date): {
  readonly windowStartedAt: Date;
  readonly resetAt: Date;
} {
  if (!Number.isFinite(at.getTime())) throw new Error("Invalid quota clock");
  const current = parts(at);
  const nextDay = new Date(
    Date.UTC(current.year, current.month - 1, current.day + 1),
  );
  return {
    windowStartedAt: midnight(current.year, current.month, current.day),
    resetAt: midnight(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
    ),
  };
}

export function nextPacificMidnight(at: Date): Date {
  return pacificDailyQuotaWindow(at).resetAt;
}
