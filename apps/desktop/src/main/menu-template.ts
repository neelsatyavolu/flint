import type { MenuItemConstructorOptions } from "electron";

export type MenuSend = (action: string, arg?: string) => void;

/**
 * Native menu. Items send an action string to the renderer through `send`.
 * Single-key shortcuts are shown but not registered (registerAccelerator: false)
 * so the renderer keeps them and typing in fields still works.
 */
export function buildMenuTemplate(opts: { isMac: boolean; isDev: boolean; send: MenuSend; checkForUpdates?: () => void }): MenuItemConstructorOptions[] {
  const { isMac, isDev, send, checkForUpdates } = opts;
  const item = (label: string, action: string, accelerator?: string, display = false): MenuItemConstructorOptions => ({
    label,
    ...(accelerator ? { accelerator } : {}),
    ...(display ? { registerAccelerator: false } : {}),
    // macOS ignores registerAccelerator and still fires single-key items (E, R, #) on a plain keypress the page
    // didn't consume, such as typing in the reply editor. The renderer's own shortcuts handle these keys and skip
    // text fields, so a display-only item acts only on a real menu click.
    click: (_item, _window, event) => {
      if (display && event?.triggeredByAccelerator) return;
      send(action);
    },
  });

  const appMenu: MenuItemConstructorOptions = {
    label: "Penfold",
    submenu: [
      { role: "about" },
      ...(checkForUpdates ? [{ label: "Check for Updates...", click: checkForUpdates }] : []),
      { type: "separator" },
      item("Settings...", "settings", "CmdOrCtrl+,"),
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" },
      { role: "hideOthers" },
      { role: "unhide" },
      { type: "separator" },
      { role: "quit" },
    ],
  };

  const file: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      item("New Message", "compose", "CmdOrCtrl+N"),
      { type: "separator" },
      item("Print...", "print", "CmdOrCtrl+P"),
      { type: "separator" },
      { role: "close" },
    ],
  };

  const edit: MenuItemConstructorOptions = {
    label: "Edit",
    submenu: [
      // The renderer decides: text undo inside a field, otherwise undo of the last mail action.
      item("Undo", "undo", "CmdOrCtrl+Z"),
      { role: "redo" }, { type: "separator" },
      { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" },
      { role: "delete" }, { role: "selectAll" },
    ],
  };

  const view: MenuItemConstructorOptions = {
    label: "View",
    submenu: [
      item("Toggle Sidebar", "toggle-sidebar", "CmdOrCtrl+\\"),
      { type: "separator" },
      item("Split Layout", "layout:split"),
      item("Full Screen Layout", "layout:full"),
      { type: "separator" },
      // Zoom steps through Settings > Appearance > Text size in the renderer, so the two stay one saved setting.
      item("Actual Size", "text-size:reset", "CmdOrCtrl+0"),
      item("Zoom In", "text-size:bigger", "CmdOrCtrl+Plus"),
      // Hidden twin so Cmd+= zooms in without Shift.
      { ...item("Zoom In", "text-size:bigger", "CmdOrCtrl+="), visible: false },
      item("Zoom Out", "text-size:smaller", "CmdOrCtrl+-"),
      { type: "separator" },
      { role: "togglefullscreen" },
      ...(isDev
        ? ([
            { type: "separator" },
            { role: "reload", accelerator: "Alt+CmdOrCtrl+R" },
            { role: "toggleDevTools" },
          ] as MenuItemConstructorOptions[])
        : []),
    ],
  };

  const message: MenuItemConstructorOptions = {
    label: "Message",
    submenu: [
      item("Reply", "reply", "CmdOrCtrl+R"),
      item("Reply All", "reply-all", "Shift+CmdOrCtrl+R"),
      item("Forward", "forward", "Shift+CmdOrCtrl+F"),
      { type: "separator" },
      item("Archive", "archive", "E", true),
      item("Trash", "trash", "Backspace", true),
      item("Pin", "pin", "S", true),
      item("Snooze", "snooze", "H", true),
      item("Mark Unread", "mark-unread", "U", true),
      { type: "separator" },
      item("Empty Trash...", "empty-trash"),
    ],
  };

  const go: MenuItemConstructorOptions = {
    label: "Go",
    submenu: [
      item("Back", "back", "CmdOrCtrl+[", true),
      item("Forward", "forward-place", "CmdOrCtrl+]", true),
      { type: "separator" },
      item("Inbox", "go:inbox"),
      item("Sent", "go:sent"),
      item("Drafts", "go:drafts"),
      item("Pins", "go:pins"),
      item("Snoozed", "go:snoozed"),
      item("Archive", "go:archive"),
      item("Trash", "go:trash"),
      item("Home", "go:home"),
      item("Calendar", "calendar"),
    ],
  };

  const windowMenu: MenuItemConstructorOptions = {
    label: "Window",
    submenu: isMac
      ? [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }]
      : [{ role: "minimize" }, { role: "zoom" }, { role: "close" }],
  };

  const help: MenuItemConstructorOptions = {
    role: "help",
    submenu: [item("Keyboard Shortcuts", "shortcuts")],
  };

  return [...(isMac ? [appMenu] : []), file, edit, view, message, go, windowMenu, help];
}
