import { create } from "zustand";
import type { AccountId, FlintApi, Settings, ThreadId } from "@flint/core";
import { pickAdvance, type NotifyInput } from "./actions";
import type { ListStore } from "./listStore";
import type { NavStore } from "./nav";

export type DeleteRequest = { kind: "threads"; ids: ThreadId[] } | { kind: "empty"; role: "trash" | "spam"; accountId?: AccountId };

/** What the "Delete forever" dialog asks about. Nothing is deleted for good without it. */
export const useDeleteRequest = create<{ request: DeleteRequest | null }>(() => ({ request: null }));

export function askDeleteForever(ids: ThreadId[]): void {
  const real = ids.filter((id) => id > 0);
  if (real.length) useDeleteRequest.setState({ request: { kind: "threads", ids: real } });
}
export function askEmpty(role: "trash" | "spam", accountId?: AccountId): void {
  useDeleteRequest.setState({ request: { kind: "empty", role, accountId } });
}

type Deps = { api: Pick<FlintApi, "deleteForever" | "emptyFolder">; list: ListStore; nav: NavStore; notify: (t: NotifyInput) => void; getSettings: () => Settings | undefined };

/** Runs a confirmed request. The rows leave at once and come back if the server didn't delete them. */
export async function runDeleteRequest({ api, list, nav, notify, getSettings }: Deps, request: DeleteRequest): Promise<void> {
  const { openId, selected } = nav.getState();
  const ids = request.kind === "threads" ? request.ids : list.getState().raw.map((i) => i.id);
  if (openId !== null && ids.includes(openId)) {
    nav.getState().openThread(request.kind === "empty" ? null : pickAdvance(list.getState().items, openId, ids, getSettings()?.inbox.afterArchive ?? "next"));
  }
  if (selected.length) nav.getState().setSelected(selected.filter((id) => !ids.includes(id)));
  list.getState().hide(ids);
  try {
    if (request.kind === "threads") {
      await api.deleteForever(ids);
      notify({ message: ids.length === 1 ? "Deleted forever" : `Deleted ${ids.length} conversations forever` });
    } else {
      await api.emptyFolder(request.role, request.accountId);
      notify({ message: request.role === "trash" ? "Trash is empty" : "Spam is empty" });
    }
  } catch (error) {
    notify({ message: (error as Error).message || "Couldn't delete that. Try again.", level: "error" });
  }
  await list.getState().refresh();
  list.getState().unhide(ids);
}
