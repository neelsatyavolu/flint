import { expect, it } from "vitest";
import { settingsSchema, settingsPatchSchema, DEFAULT_SETTINGS, deepMerge } from "./settings";

it("reads the one alert time older versions stored", () => {
  expect(settingsSchema.parse(deepMerge(DEFAULT_SETTINGS, { calendar: { alertMinutes: 10 } })).calendar.alertMinutes).toEqual([10]);
  expect(settingsPatchSchema.parse({ calendar: { alertMinutes: [] } }).calendar!.alertMinutes).toEqual([]);
  expect(settingsPatchSchema.safeParse({ calendar: { alertMinutes: [1, 2, 3, 4, 5, 6] } }).success).toBe(false);
});
