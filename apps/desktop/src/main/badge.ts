import type { FlintApi } from "@flint/core/api";
import type { Settings } from "@flint/core/types";

const PAGE = 200;
const MAX_PAGES = 25;

type BadgeApi = Pick<FlintApi, "getSidebar" | "listThreads"> & {
  focusedInboxUnreadCount?: () => number | Promise<number>;
};

/**
 * The number the dock badge shows: unread threads in the unified inbox, unread people threads there, or nothing.
 * Both counts leave out accounts hidden from the unified inbox.
 */
export async function badgeCount(mode: Settings["notifications"]["badge"], api: BadgeApi): Promise<number> {
  if (mode === "off") return 0;
  if (mode === "unified_unread") return (await api.getSidebar()).counts.inbox;
  if (typeof api.focusedInboxUnreadCount === "function") return await api.focusedInboxUnreadCount();
  let total = 0;
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await api.listThreads({ view: "inbox", focused: true, unreadOnly: true, limit: PAGE, ...(cursor ? { cursor } : {}) });
    total += page.items.length;
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return total;
}

export type BadgeDeps = {
  getUnread: () => Promise<number>;
  setBadge: (count: number) => void;
  throttleMs?: number;
};

export type BadgeUpdater = {
  request(): void;
  dispose(): void;
};

/**
 * Throttled dock badge updater. The first request runs now; further requests
 * within the window collapse into one trailing run.
 */
export function createBadgeUpdater({ getUnread, setBadge, throttleMs = 1000 }: BadgeDeps): BadgeUpdater {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let pending = false;
  let disposed = false;

  const schedule = (): void => {
    if (disposed || timer) return;
    const wait = Math.max(0, last + throttleMs - Date.now());
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, wait);
  };

  const run = async (): Promise<void> => {
    if (disposed) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    pending = false;
    last = Date.now();
    try {
      const count = await getUnread();
      if (!disposed) setBadge(Math.max(0, count));
    } catch {
      // Keep the previous badge when the count is unavailable.
    } finally {
      inFlight = false;
      if (pending && !disposed) {
        pending = false;
        schedule();
      }
    }
  };

  return {
    request(): void {
      if (disposed) return;
      if (inFlight) {
        pending = true;
        return;
      }
      schedule();
    },
    dispose(): void {
      disposed = true;
      pending = false;
      clearTimeout(timer ?? undefined);
      timer = null;
    },
  };
}
