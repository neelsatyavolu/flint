import { create } from "zustand";
import { navStore, type NavState, type NavTarget } from "./nav";

const MAX = 50;
type History = { back: NavTarget[]; forward: NavTarget[] };

/** Mailboxes visited before and after this one, for Back and Forward (Cmd+[ and Cmd+]). */
export const useNavHistory = create<History>(() => ({ back: [], forward: [] }));

const placeOf = (s: NavState): NavTarget => ({ view: s.view, accountId: s.accountId, folderId: s.folderId, projectId: s.projectId, category: s.category });
const same = (a: NavTarget, b: NavTarget) => a.view === b.view && a.accountId === b.accountId && a.folderId === b.folderId && a.projectId === b.projectId && a.category === b.category;

let travelling = false;

navStore.subscribe((now, before) => {
  const [to, from] = [placeOf(now), placeOf(before)];
  if (travelling || same(to, from)) return;
  useNavHistory.setState((h) => ({ back: [...h.back, from].slice(-MAX), forward: [] }));
});

/** Goes to the mailbox before (or after) this one. Returns false when there is none. */
export function travel(direction: "back" | "forward"): boolean {
  const h = useNavHistory.getState();
  const target = h[direction].at(-1);
  if (!target) return false;
  const here = placeOf(navStore.getState());
  travelling = true;
  navStore.getState().go(target);
  travelling = false;
  useNavHistory.setState(direction === "back"
    ? { back: h.back.slice(0, -1), forward: [...h.forward, here] }
    : { back: [...h.back, here], forward: h.forward.slice(0, -1) });
  return true;
}
