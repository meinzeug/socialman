"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { apiRequest, workspacePath } from "../lib/api";
import type { SearchResult, WorkspaceNotification } from "../lib/types";
import { formatDate } from "./ui";

export function CommandCenter({
  workspaceId,
}: {
  readonly workspaceId: string;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly SearchResult[]>([]);
  const [notifications, setNotifications] = useState<
    readonly WorkspaceNotification[]
  >([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
      }
      if (event.key === "Escape") {
        setSearchOpen(false);
        setNotificationsOpen(false);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    let active = true;
    apiRequest<readonly WorkspaceNotification[]>(
      workspacePath(workspaceId, "notifications?limit=30"),
    )
      .then((value) => {
        if (active) setNotifications(value);
      })
      .catch(() => {
        // The authenticated shell continues to work while notifications retry on open.
      });
    return () => {
      active = false;
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!searchOpen || query.trim().length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    let active = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void apiRequest<readonly SearchResult[]>(
        workspacePath(
          workspaceId,
          `search?q=${encodeURIComponent(query.trim())}&limit=20`,
        ),
      )
        .then((value) => {
          if (active) setResults(value);
        })
        .catch(() => {
          if (active) setResults([]);
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, searchOpen, workspaceId]);

  async function loadNotifications(): Promise<void> {
    setNotifications(
      await apiRequest<readonly WorkspaceNotification[]>(
        workspacePath(workspaceId, "notifications?limit=30"),
      ),
    );
  }

  async function openNotifications(): Promise<void> {
    const next = !notificationsOpen;
    setNotificationsOpen(next);
    setSearchOpen(false);
    if (next) await loadNotifications();
  }

  async function markRead(notification: WorkspaceNotification): Promise<void> {
    if (notification.status === "UNREAD") {
      await apiRequest<WorkspaceNotification>(
        workspacePath(workspaceId, `notifications/${notification.id}/read`),
        { method: "PATCH", body: "{}" },
      );
      await loadNotifications();
    }
  }

  const unread = notifications.filter(
    (notification) => notification.status === "UNREAD",
  ).length;

  return (
    <>
      <button
        type="button"
        className="command-button"
        onClick={() => {
          setSearchOpen(true);
          setNotificationsOpen(false);
        }}
      >
        <span>⌕</span> Suchen <kbd>Ctrl K</kbd>
      </button>
      <button
        type="button"
        className="icon-button notification-button"
        aria-label="Benachrichtigungen"
        onClick={() => void openNotifications()}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
        </svg>
        {unread > 0 ? <span /> : null}
      </button>

      {searchOpen ? (
        <div
          className="overlay"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSearchOpen(false);
          }}
        >
          <section
            className="command-palette"
            role="dialog"
            aria-modal="true"
            aria-label="Globale Suche"
          >
            <label className="command-input">
              <span>⌕</span>
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Kommentare, Content, Accounts, Posts, Benutzer …"
              />
              <kbd>ESC</kbd>
            </label>
            <div className="command-results">
              {query.trim().length < 2 ? (
                <p>Mindestens zwei Zeichen eingeben.</p>
              ) : searching ? (
                <p>Suche läuft …</p>
              ) : results.length === 0 ? (
                <p>Keine Treffer.</p>
              ) : (
                results.map((result) => (
                  <Link
                    key={`${result.type}-${result.id}`}
                    href={result.href}
                    onClick={() => setSearchOpen(false)}
                  >
                    <span>{result.type.slice(0, 2)}</span>
                    <span>
                      <strong>{result.title}</strong>
                      <small>{result.subtitle ?? result.type}</small>
                    </span>
                    <b>↵</b>
                  </Link>
                ))
              )}
            </div>
          </section>
        </div>
      ) : null}

      {notificationsOpen ? (
        <aside className="notification-popover">
          <header>
            <div>
              <p className="eyebrow">ACTION CENTER</p>
              <h2>Benachrichtigungen</h2>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => setNotificationsOpen(false)}
              aria-label="Schließen"
            >
              ×
            </button>
          </header>
          <div className="notification-list">
            {notifications.length === 0 ? (
              <p className="muted">Keine Benachrichtigungen.</p>
            ) : (
              notifications.map((notification) => (
                <Link
                  href={notification.actionUrl ?? "/dashboard"}
                  key={notification.id}
                  className={notification.status === "UNREAD" ? "unread" : ""}
                  onClick={() => {
                    void markRead(notification);
                    setNotificationsOpen(false);
                  }}
                >
                  <span
                    className={`notification-severity ${notification.severity.toLowerCase()}`}
                  />
                  <span>
                    <strong>{notification.title}</strong>
                    <p>{notification.message}</p>
                    <small>{formatDate(notification.createdAt)}</small>
                  </span>
                </Link>
              ))
            )}
          </div>
        </aside>
      ) : null}
    </>
  );
}
