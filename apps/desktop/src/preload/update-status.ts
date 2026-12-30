/** Where an app update stands. Main owns it; the window draws it (shell/UpdateCard). */
export type UpdateStatus =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current"; version: string }
  /** `percent` is 0 to 100; it is null until the download reports its size. */
  | { phase: "downloading"; version: string; percent: number | null; transferred: number; total: number }
  | { phase: "ready"; version: string }
  | { phase: "installing"; version: string }
  | { phase: "error"; message: string };

/** `asked` goes up each time the user checks for updates, so a card they closed comes back when they ask again. */
export type UpdateSnapshot = UpdateStatus & { asked: number };
