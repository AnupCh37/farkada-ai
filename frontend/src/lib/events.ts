import { API_URL } from "@/lib/api";

export type LiveUpdatesStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "paused";

type LiveUpdatesStatusHandler = (
  status: LiveUpdatesStatus,
  message?: string
) => void;

export function subscribeToDataChanges(
  onChange: () => void | Promise<void>,
  onStatusChange: LiveUpdatesStatusHandler
): () => void {
  let stopped = false;
  let reconnectDelay = 1000;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let refreshing = false;
  let refreshQueued = false;

  function refreshData() {
    if (refreshing) {
      refreshQueued = true;
      return;
    }
    refreshing = true;
    void Promise.resolve()
      .then(onChange)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "The dashboard could not refresh.";
        onStatusChange("connected", message);
      })
      .finally(() => {
        refreshing = false;
        if (refreshQueued) {
          refreshQueued = false;
          refreshData();
        }
      });
  }

  function scheduleReconnect(message: string) {
    if (stopped || document.visibilityState === "hidden" || reconnectTimer) return;
    onStatusChange("reconnecting", message);
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  async function connect() {
    if (stopped || document.visibilityState === "hidden") return;
    const token = localStorage.getItem("farkada_token");
    if (!token) {
      scheduleReconnect("Live updates need an active sign-in. Reconnecting...");
      return;
    }

    const streamController = new AbortController();
    controller = streamController;
    onStatusChange("connecting");

    try {
      const response = await fetch(`${API_URL}/api/events`, {
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        signal: streamController.signal,
      });
      if (!response.ok) {
        const message = response.status === 401 || response.status === 403
          ? "Live updates authentication failed. Sign in again to restore updates."
          : `Live updates unavailable (HTTP ${response.status}); reconnecting...`;
        scheduleReconnect(message);
        return;
      }
      if (!response.body) {
        scheduleReconnect("Live updates stream unavailable; reconnecting...");
        return;
      }

      reconnectDelay = 1000;
      onStatusChange("connected");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!stopped && !streamController.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.match(/\r?\n\r?\n/);
        while (boundary?.index !== undefined) {
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const eventLine = frame
            .split(/\r?\n/)
            .find((line) => line.startsWith("event:"));
          const eventName = eventLine?.slice("event:".length).trim();
          if (eventName === "connected" || eventName === "data_changed") {
            refreshData();
          }
          boundary = buffer.match(/\r?\n\r?\n/);
        }
      }

      if (!streamController.signal.aborted) {
        scheduleReconnect("Live updates connection closed; reconnecting...");
      }
    } catch (error) {
      if (!stopped && !streamController.signal.aborted) {
        const message = error instanceof Error
          ? `Live updates disconnected: ${error.message}`
          : "Live updates disconnected; reconnecting...";
        scheduleReconnect(message);
      }
    } finally {
      if (controller === streamController) {
        controller = null;
      }
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === "hidden") {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      controller?.abort();
      onStatusChange("paused");
      return;
    }
    reconnectDelay = 1000;
    void connect();
  }

  document.addEventListener("visibilitychange", handleVisibilityChange);
  if (document.visibilityState === "hidden") {
    onStatusChange("paused");
  } else {
    void connect();
  }

  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    controller?.abort();
  };
}
