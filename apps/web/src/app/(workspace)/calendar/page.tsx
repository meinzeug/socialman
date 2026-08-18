"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  ErrorBanner,
  LoadingPanel,
  PageHeader,
  StatusBadge,
} from "../../../components/ui";
import { apiRequest, workspacePath } from "../../../lib/api";
import type { CalendarEntry } from "../../../lib/types";
import { subscribeWorkspaceRefresh } from "../../../lib/workspace-events";
import { useAuth } from "../../providers";

type CalendarView = "month" | "week" | "list";

function startOfWeek(value: Date): Date {
  const result = new Date(value);
  const day = (result.getDay() + 6) % 7;
  result.setDate(result.getDate() - day);
  result.setHours(0, 0, 0, 0);
  return result;
}

function rangeFor(view: CalendarView, cursor: Date): [Date, Date] {
  if (view === "month") {
    return [
      new Date(cursor.getFullYear(), cursor.getMonth(), 1),
      new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1),
    ];
  }
  const from = view === "week" ? startOfWeek(cursor) : new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + (view === "week" ? 7 : 90));
  return [from, to];
}

function dayKey(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export default function CalendarPage() {
  const { workspaceId } = useAuth();
  const [view, setView] = useState<CalendarView>("month");
  const [cursor, setCursor] = useState(() => new Date());
  const [entries, setEntries] = useState<readonly CalendarEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const range = useMemo(() => rangeFor(view, cursor), [cursor, view]);

  const load = useCallback(async () => {
    if (workspaceId === null) return;
    const parameters = new URLSearchParams({
      from: range[0].toISOString(),
      to: range[1].toISOString(),
    });
    try {
      setEntries(
        await apiRequest<readonly CalendarEntry[]>(
          workspacePath(workspaceId, `calendar?${parameters.toString()}`),
        ),
      );
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Kalender konnte nicht geladen werden.",
      );
    }
  }, [range, workspaceId]);

  useEffect(() => {
    void load();
    return subscribeWorkspaceRefresh(() => void load());
  }, [load]);

  function move(direction: -1 | 1): void {
    setCursor((current) => {
      const next = new Date(current);
      if (view === "month") next.setMonth(next.getMonth() + direction);
      else
        next.setDate(next.getDate() + direction * (view === "week" ? 7 : 90));
      return next;
    });
  }

  const title =
    view === "month"
      ? cursor.toLocaleDateString("de-DE", { month: "long", year: "numeric" })
      : `${range[0].toLocaleDateString("de-DE")} – ${new Date(range[1].getTime() - 1).toLocaleDateString("de-DE")}`;
  const gridStart = startOfWeek(range[0]);
  const days = Array.from({ length: view === "month" ? 42 : 7 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(date.getDate() + index);
    return date;
  });

  return (
    <>
      <PageHeader
        eyebrow="CONTENT OPERATIONS"
        title="Calendar"
        description="Geplante Veröffentlichungen mit Zielstatus und ursprünglicher Zeitzone."
      />
      <section className="calendar-toolbar panel">
        <div>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => move(-1)}
          >
            ←
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => setCursor(new Date())}
          >
            Heute
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => move(1)}
          >
            →
          </button>
          <h2>{title}</h2>
        </div>
        <div className="filter-tabs">
          {(["month", "week", "list"] as const).map((item) => (
            <button
              type="button"
              key={item}
              className={view === item ? "active" : ""}
              onClick={() => setView(item)}
            >
              {item === "month" ? "Monat" : item === "week" ? "Woche" : "Liste"}
            </button>
          ))}
        </div>
      </section>
      {error === null ? null : <ErrorBanner message={error} />}
      {entries === null ? (
        <LoadingPanel />
      ) : view === "list" ? (
        <section className="panel calendar-list">
          {entries.length === 0 ? (
            <p className="muted">Keine geplanten Posts in diesem Zeitraum.</p>
          ) : (
            entries.map((entry) => (
              <article key={entry.id}>
                <time>
                  {new Date(entry.scheduledAt).toLocaleString("de-DE")}
                </time>
                <span>
                  <strong>{entry.contentTitle ?? "Ohne Titel"}</strong>
                  <small>
                    {entry.brandName} ·{" "}
                    {entry.targets
                      .map((target) => target.accountDisplayName)
                      .join(", ")}
                  </small>
                </span>
                <StatusBadge value={entry.status} />
              </article>
            ))
          )}
        </section>
      ) : (
        <section className={`calendar-grid panel ${view}`}>
          {days.map((day) => {
            const dayEntries = entries.filter(
              (entry) => dayKey(entry.scheduledAt) === dayKey(day),
            );
            const outside =
              view === "month" && day.getMonth() !== cursor.getMonth();
            return (
              <article
                key={day.toISOString()}
                className={outside ? "outside" : ""}
              >
                <header>
                  <span>
                    {day.toLocaleDateString("de-DE", { weekday: "short" })}
                  </span>
                  <strong>{day.getDate()}</strong>
                </header>
                {dayEntries.map((entry) => (
                  <div
                    className="calendar-event"
                    key={entry.id}
                    title={entry.targets
                      .map((target) => target.accountDisplayName)
                      .join(", ")}
                  >
                    <time>
                      {new Date(entry.scheduledAt).toLocaleTimeString("de-DE", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    <strong>{entry.contentTitle ?? "Ohne Titel"}</strong>
                    <small>
                      {entry.targets
                        .map((target) => target.platform.toUpperCase())
                        .join(" · ")}
                    </small>
                  </div>
                ))}
              </article>
            );
          })}
        </section>
      )}
    </>
  );
}
