"use client";

import { useEffect, useState } from "react";

import { apiUrl, workspacePath } from "./api";

export const WORKSPACE_EVENT = "socialman:workspace-event";

export interface WorkspaceEvent {
  readonly id: string;
  readonly name: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly occurredAt: string;
}

export type RealtimeStatus = "connecting" | "connected" | "reconnecting";

function dispatchWorkspaceEvent(event: WorkspaceEvent | null): void {
  window.dispatchEvent(
    new CustomEvent<WorkspaceEvent | null>(WORKSPACE_EVENT, { detail: event }),
  );
}

export function useWorkspaceRealtime(
  workspaceId: string | null,
): RealtimeStatus {
  const [status, setStatus] = useState<RealtimeStatus>("connecting");

  useEffect(() => {
    if (workspaceId === null) return;
    let fallbackTimer: number | null = null;
    const source = new EventSource(
      apiUrl(workspacePath(workspaceId, "events/stream")),
      { withCredentials: true },
    );
    const stopFallback = (): void => {
      if (fallbackTimer !== null) {
        window.clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    };
    const startFallback = (): void => {
      fallbackTimer ??= window.setInterval(
        () => dispatchWorkspaceEvent(null),
        10_000,
      );
    };
    source.onopen = () => {
      setStatus("connected");
      stopFallback();
    };
    source.onerror = () => {
      setStatus("reconnecting");
      startFallback();
    };
    source.addEventListener("workspace-event", (rawEvent) => {
      try {
        dispatchWorkspaceEvent(
          JSON.parse((rawEvent as MessageEvent<string>).data) as WorkspaceEvent,
        );
      } catch {
        dispatchWorkspaceEvent(null);
      }
    });
    source.addEventListener("workspace-reset", () => {
      dispatchWorkspaceEvent(null);
    });
    return () => {
      source.close();
      stopFallback();
    };
  }, [workspaceId]);

  return status;
}

export function subscribeWorkspaceRefresh(listener: () => void): () => void {
  let timer: number | null = null;
  const handle = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(listener, 100);
  };
  window.addEventListener(WORKSPACE_EVENT, handle);
  return () => {
    window.removeEventListener(WORKSPACE_EVENT, handle);
    if (timer !== null) window.clearTimeout(timer);
  };
}
