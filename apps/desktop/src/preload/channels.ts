/** IPC channel names shared by main and preload. */
export const CHANNELS = {
  call: "flint:call",
  event: "flint:event",
  openExternal: "flint:open-external",
  openThread: "flint:open-thread",
  /** Whether Penfold opens mailto links, and making it so. */
  mailLinks: "flint:mail-links",
  mailLinksTake: "flint:mail-links-take",
  menu: "flint:menu",
  revealExtension: "flint:reveal-extension",
  claudeDesktop: "flint:claude-desktop",
  /** Set up iPhone (Settings > Devices). The window invokes these; main answers events on pairingEvent. */
  pairingStart: "flint:pairing-start",
  pairingApprove: "flint:pairing-approve",
  pairingCancel: "flint:pairing-cancel",
  pairingDevices: "flint:pairing-devices",
  pairingForget: "flint:pairing-forget",
  pairingEvent: "flint:pairing-event",
  /** Main asks the window to save unsaved drafts before quitting; the window answers on draftsFlushed. */
  flushDrafts: "flint:flush-drafts",
  draftsFlushed: "flint:drafts-flushed",
  /** Main tells the window whether it is full screen, where macOS hides the window buttons. */
  fullScreen: "flint:full-screen",
  /** The calendar in the menu bar: its panel and alert windows call these; main says when the panel opens. */
  panelHide: "flint:panel-hide",
  panelOpen: "flint:panel-open",
  panelShown: "flint:panel-shown",
  /** The event card beside the panel: the panel says which event, the card says how tall it is, and passes what was pressed back. */
  cardShow: "flint:card-show",
  cardNow: "flint:card-now",
  cardFit: "flint:card-fit",
  cardAct: "flint:card-act",
  alertLater: "flint:alert-later",
  alertSmall: "flint:alert-small",
  /** App updates: the window reads the status once, then main pushes changes. */
  updateStatus: "flint:update-status",
  updateEvent: "flint:update-event",
  updateCheck: "flint:update-check",
  updateInstall: "flint:update-install",
} as const;
