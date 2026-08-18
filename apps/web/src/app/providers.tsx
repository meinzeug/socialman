"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { ApiError, apiRequest } from "../lib/api";
import type { Session } from "../lib/types";

type Theme = "light" | "dark" | "system";

interface AuthContextValue {
  readonly session: Session | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly workspaceId: string | null;
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  refresh(): Promise<void>;
}

interface ThemeContextValue {
  readonly theme: Theme;
  setTheme(theme: Theme): void;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const ThemeContext = createContext<ThemeContextValue | null>(null);

function applyTheme(theme: Theme): void {
  const dark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset["theme"] = dark ? "dark" : "light";
}

export function Providers({ children }: { readonly children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [theme, setThemeState] = useState<Theme>("system");

  const refresh = useCallback(async () => {
    try {
      const next = await apiRequest<Session>("/api/v1/auth/session");
      setSession(next);
      setError(null);
    } catch (requestError) {
      setSession(null);
      if (!(requestError instanceof ApiError && requestError.status === 401)) {
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Die Sitzung konnte nicht geladen werden.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const stored = window.localStorage.getItem("social-man-theme");
    const initial: Theme =
      stored === "light" || stored === "dark" || stored === "system"
        ? stored
        : "system";
    setThemeState(initial);
    applyTheme(initial);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = (): void => {
      if (theme === "system") applyTheme(theme);
    };
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    window.localStorage.setItem("social-man-theme", next);
    applyTheme(next);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    setError(null);
    await apiRequest("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const next = await apiRequest<Session>("/api/v1/auth/session");
    setSession(next);
  }, []);

  const logout = useCallback(async () => {
    await apiRequest<void>("/api/v1/auth/logout", { method: "POST" });
    setSession(null);
  }, []);

  const authValue = useMemo<AuthContextValue>(
    () => ({
      session,
      loading,
      error,
      workspaceId: session?.workspaces[0]?.id ?? null,
      login,
      logout,
      refresh,
    }),
    [session, loading, error, login, logout, refresh],
  );
  const themeValue = useMemo<ThemeContextValue>(
    () => ({ theme, setTheme }),
    [theme, setTheme],
  );

  return (
    <ThemeContext.Provider value={themeValue}>
      <AuthContext.Provider value={authValue}>{children}</AuthContext.Provider>
    </ThemeContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (value === null) throw new Error("useAuth must be used inside Providers");
  return value;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === null) throw new Error("useTheme must be used inside Providers");
  return value;
}
