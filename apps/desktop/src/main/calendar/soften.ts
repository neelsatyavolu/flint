import { spawn, type ChildProcess } from "node:child_process";
import { logger } from "@flint/core/log";
import { nativeTheme, type Rectangle } from "electron";
import { calendarHelperPath } from "../platform";

const log = logger("calendar-bar");
/** From the bottom edge up to where the blur has faded out. */
const HEIGHT = 190;

/** Blurs the bottom of the screen behind the reminder bar, fading out upwards. Electron can't draw that, so the calendar helper does; it leaves when its stdin closes. */
export function createSoftener(): (area: Rectangle | null) => void {
  let child: ChildProcess | null = null;
  return (area) => {
    child?.stdin?.end();
    child = null;
    const path = area && calendarHelperPath();
    if (!area || !path) return;
    const height = Math.min(HEIGHT, area.height);
    child = spawn(path, ["--soften", ...[area.x, area.y + area.height - height, area.width, height].map(String), nativeTheme.shouldUseDarkColors ? "dark" : "light"], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", (error) => log.warn("couldn't blur the screen", { message: error.message }));
    child.stdin?.on("error", () => undefined);
  };
}
