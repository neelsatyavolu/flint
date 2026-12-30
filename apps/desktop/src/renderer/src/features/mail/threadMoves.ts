/** Moves within the open conversation. The keys and the menu send them; the thread on screen acts on them. */
export type ThreadMove = "next" | "previous" | "expand" | "collapse";
export const THREAD_MOVE_EVENT = "flint:thread-move";

export function moveInThread(move: ThreadMove): void {
  window.dispatchEvent(new CustomEvent<ThreadMove>(THREAD_MOVE_EVENT, { detail: move }));
}
