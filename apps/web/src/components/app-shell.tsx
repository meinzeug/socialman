"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { useAuth, useTheme } from "../app/providers";
import { useWorkspaceRealtime } from "../lib/workspace-events";
import { CommandCenter } from "./command-center";

const navigation = [
  { href: "/dashboard", label: "Dashboard", icon: "grid" },
  { href: "/create", label: "Create", icon: "plus" },
  { href: "/content", label: "Content", icon: "play" },
  { href: "/calendar", label: "Calendar", icon: "calendar" },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/moderation", label: "Moderation", icon: "shield" },
  { href: "/accounts", label: "Accounts", icon: "users" },
  { href: "/analytics", label: "Analytics", icon: "chart" },
  { href: "/ai", label: "AI", icon: "cpu" },
  { href: "/automations", label: "Automations", icon: "workflow" },
  { href: "/system", label: "System", icon: "activity" },
  { href: "/settings", label: "Settings", icon: "settings" },
] as const;

function Icon({ name }: { readonly name: string }) {
  const paths: Record<string, ReactNode> = {
    grid: <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />,
    plus: <path d="M12 5v14M5 12h14" />,
    play: <path d="M7 4.5v15l12-7.5z" />,
    calendar: <path d="M4 6h16v14H4zM8 3v6M16 3v6M4 10h16" />,
    inbox: <path d="M4 4h16v15H4zM4 14h4l2 2h4l2-2h4" />,
    shield: (
      <path d="M12 3 5 6v5c0 4.6 2.8 8 7 10 4.2-2 7-5.4 7-10V6zM9 12l2 2 4-4" />
    ),
    users: (
      <path d="M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 20v-2a4 4 0 0 0-3-3.87M16 2.13a4 4 0 0 1 0 7.75" />
    ),
    chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20V7" />,
    cpu: (
      <path d="M8 8h8v8H8zM9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 15h3M1 9h3M1 15h3" />
    ),
    activity: <path d="M3 12h4l2-7 4 14 2-7h6" />,
    workflow: (
      <path d="M5 5h5v5H5zM14 14h5v5h-5zM7.5 10v3a3 3 0 0 0 3 3H14M14 5h3a2 2 0 0 1 2 2v3" />
    ),
    settings: (
      <path d="M12 15.5A3.5 3.5 0 1 0 12 8a3.5 3.5 0 0 0 0 7.5ZM19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21H9.6v-.1A1.7 1.7 0 0 0 8.5 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3V9.6h.1A1.7 1.7 0 0 0 4.6 8.5a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.1A1.7 1.7 0 0 0 15.5 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.12.38.33.72.6 1 .3.28.68.42 1.1.4h.1v4h-.1a1.7 1.7 0 0 0-1.7.6Z" />
    ),
    moon: (
      <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2Z" />
    ),
    menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

export function AppShell({ children }: { readonly children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { session, loading, workspaceId, logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const [menuOpen, setMenuOpen] = useState(false);
  const realtimeStatus = useWorkspaceRealtime(workspaceId);

  useEffect(() => {
    if (!loading && session === null) router.replace("/login");
  }, [loading, router, session]);

  if (loading || session === null || workspaceId === null) {
    return (
      <main className="boot-screen">
        <div className="brand-mark">SM</div>
        <span className="spinner" />
      </main>
    );
  }

  const workspace = session.workspaces.find((item) => item.id === workspaceId);
  const nextTheme =
    theme === "system" ? "dark" : theme === "dark" ? "light" : "system";

  return (
    <div className="app-frame">
      <aside className={`sidebar ${menuOpen ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">SM</div>
          <div>
            <strong>Social MAN</strong>
            <span>Operations</span>
          </div>
        </div>
        <div className="workspace-switcher">
          <span className="workspace-avatar">S</span>
          <div>
            <strong>{workspace?.name ?? "Workspace"}</strong>
            <span>{workspace?.role ?? "MEMBER"}</span>
          </div>
          <span aria-hidden="true">⌄</span>
        </div>
        <nav className="sidebar-nav" aria-label="Hauptnavigation">
          <p>Workspace</p>
          {navigation.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={active ? "active" : ""}
                onClick={() => setMenuOpen(false)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <div className="demo-indicator">
            <span /> {realtimeStatus === "connected" ? "Live" : "Verbindung …"}
          </div>
          <button
            type="button"
            className="user-row"
            onClick={() => void logout()}
            title="Abmelden"
          >
            <span className="user-avatar">
              {session.user.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <strong>{session.user.displayName}</strong>
              <small>{session.user.email}</small>
            </span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <button
            type="button"
            className="icon-button mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
            aria-label="Navigation öffnen"
          >
            <Icon name="menu" />
          </button>
          <CommandCenter workspaceId={workspaceId} />
          <div className="topbar-actions">
            <button
              type="button"
              className="icon-button"
              onClick={() => setTheme(nextTheme)}
              aria-label={`Darstellung: ${theme}`}
              title={`Darstellung: ${theme}`}
            >
              <Icon name="moon" />
            </button>
          </div>
        </header>
        <main className="page-container">{children}</main>
      </div>
    </div>
  );
}
