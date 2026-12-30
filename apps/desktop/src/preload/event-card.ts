// The window beside or over the menu bar panel: an event's details, or the card that makes and changes events.

/** `y` is the middle of the event's row in the panel. `draft` is the renderer's own EventDraft; main only passes it on. */
export type CardTarget = { kind: "event"; id: string; start: number; y: number } | { kind: "compose"; draft: unknown };
/** `arrow` is measured from the window's top; `side` is where the panel is. */
export type CardPlace = { arrow: number; side: "left" | "right" };
/** What the panel is asked to do. "hidden" means the panel went away. The text is an event's id, or what to save as JSON. */
export const CARD_ACTIONS = ["close", "edit", "delete", "save", "remind"] as const;
export type CardAction = (typeof CARD_ACTIONS)[number] | "hidden";
