/* electron-builder configuration (replaces electron-builder.yml so signing can follow the environment).
 *
 *   pnpm dist                  unsigned .app/.dmg/.zip → release/ (local only)
 *   ../../scripts/dist.sh --apple   Developer ID sign + notarize + staple (see APPLE_SIGNING.md)
 *
 * Signing comes from scripts/load-apple-creds.sh, which imports the Developer ID certificate into a temporary
 * keychain and exports CSC_NAME / CSC_KEYCHAIN (never CSC_LINK: electron-builder's import hits a keychain
 * partition-list bug). Notarization needs APPLE_API_KEY (path to .p8) + APPLE_API_KEY_ID + APPLE_API_ISSUER.
 *
 *   FLINT_SIGN=1|0       force signing on / off
 *   FLINT_NOTARIZE=0     skip notarization on a signed build
 */
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_IDENTITY = "Ramakrishna Satyavolu (VTQW687WBQ)";
const stripPrefix = (name) => (name || "").replace(/^(Developer ID Application|Developer ID Installer|Apple Development|Apple Distribution):\s*/i, "").trim();

// The shared loader exports APPLE_API_KEY = key id and APPLE_API_KEY_PATH = .p8 path; electron-builder wants the path.
if (process.env.APPLE_API_KEY_PATH && fs.existsSync(process.env.APPLE_API_KEY_PATH)) {
  const isPath = process.env.APPLE_API_KEY && (process.env.APPLE_API_KEY.includes(path.sep) || process.env.APPLE_API_KEY.endsWith(".p8"));
  if (!isPath) {
    if (!process.env.APPLE_API_KEY_ID && process.env.APPLE_API_KEY) process.env.APPLE_API_KEY_ID = process.env.APPLE_API_KEY;
    process.env.APPLE_API_KEY = process.env.APPLE_API_KEY_PATH;
  }
}

const hasIdentity = Boolean(process.env.CSC_KEYCHAIN || process.env.CSC_NAME);
const sign = process.env.FLINT_SIGN !== "0" && (process.env.FLINT_SIGN === "1" || hasIdentity);
const hasNotary = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
const notarize = sign && hasNotary && process.env.FLINT_NOTARIZE !== "0";
if (sign) process.env.CSC_NAME = stripPrefix(process.env.CSC_NAME || DEFAULT_IDENTITY);

process.stderr.write(
  sign
    ? `[electron-builder] Signing as ${process.env.CSC_NAME}; notarization ${notarize ? "on" : "off"}\n`
    : "[electron-builder] Building unsigned (run scripts/dist.sh --apple for a release)\n",
);

const helperBuilt = fs.existsSync(path.join(__dirname, "../autofill-helper/dist/FlintAutofill"));
if (!helperBuilt) process.stderr.write("[electron-builder] apps/autofill-helper/dist is missing: building without system-wide autofill (scripts/build-autofill-helper.sh)\n");

const aiHelperBuilt = fs.existsSync(path.join(__dirname, "../ai-helper/dist/FlintIntelligence"));
if (!aiHelperBuilt) process.stderr.write("[electron-builder] apps/ai-helper/dist is missing: building without on-device AI (scripts/build-ai-helper.sh)\n");

const calendarHelperBuilt = fs.existsSync(path.join(__dirname, "../calendar-helper/dist/FlintCalendars"));
if (!calendarHelperBuilt) process.stderr.write("[electron-builder] apps/calendar-helper/dist is missing: building without the Mac's own calendars (scripts/build-calendar-helper.sh)\n");

const extensionBuilt = fs.existsSync(path.join(__dirname, "../browser-extension/dist/chromium/manifest.json"));
if (!extensionBuilt) process.stderr.write("[electron-builder] apps/browser-extension/dist is missing: building without the browser extension (pnpm --filter @flint/browser-extension build)\n");

const claudeBuilt = fs.existsSync(path.join(__dirname, "../claude-desktop/dist/penfold.mcpb"));
if (!claudeBuilt) process.stderr.write("[electron-builder] apps/claude-desktop/dist is missing: building without the Claude Desktop extension (pnpm --filter @flint/claude-desktop build)\n");

/** @type {import('electron-builder').Configuration} */
module.exports = {
  // Keeps the ID it had as Flint: updates, macOS permissions and the keychain all go by it.
  appId: "co.xanom.flint",
  productName: "Penfold",
  copyright: "Xanom",
  directories: { output: "release", buildResources: "build" },
  asar: true,
  // runAsNode stays on: the penfold command wrapper runs the bundled CLI with ELECTRON_RUN_AS_NODE.
  electronFuses: {
    runAsNode: true,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  // The main process bundle includes every dependency, so no node_modules ship.
  files: ["out/**", "package.json", "!node_modules/**/*"],
  extraResources: [
    { from: "../cli/dist/flint.js", to: "cli/flint.js" },
    // The built verification code extension (dist/chromium and dist/firefox) for "Load unpacked" from Settings.
    // scripts/dist.sh builds it first; a build made without it simply ships no extension (Settings says so).
    // The Accessibility helper (universal binary) for system-wide code autofill; launched from Resources/autofill by the main process.
    ...(helperBuilt ? [{ from: "../autofill-helper/dist/FlintAutofill", to: "autofill/FlintAutofill" }] : []),
    // Reaches the model built into macOS for +AI on this Mac.
    ...(aiHelperBuilt ? [{ from: "../ai-helper/dist/FlintIntelligence", to: "ai/FlintIntelligence" }] : []),
    // Reads and changes the calendars and reminders set up in macOS.
    ...(calendarHelperBuilt ? [{ from: "../calendar-helper/dist/FlintCalendars", to: "calendar/FlintCalendars" }] : []),
    ...(extensionBuilt ? [{ from: "../browser-extension/dist", to: "browser-extension" }] : []),
    // The extension and skill for Claude Desktop, opened from Settings.
    ...(claudeBuilt ? [{ from: "../claude-desktop/dist", to: "claude" }] : []),
  ],
  protocols: [{ name: "Mail link", schemes: ["mailto"] }, { name: "Penfold link", schemes: ["penfold", "flint"] }],
  // The update feed: electron-builder writes app-update.yml into the app and latest-mac.yml next to the
  // builds; scripts/release.sh uploads both with the zips to the GitHub release.
  publish: [{ provider: "github", owner: "neelsatyavolu", repo: "penfold", releaseType: "release" }],
  mac: {
    category: "public.app-category.productivity",
    icon: "build/icon.png",
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ],
    // Unsigned builds never pick up whatever identity happens to be in the keychain.
    identity: sign ? process.env.CSC_NAME : null,
    hardenedRuntime: sign,
    gatekeeperAssess: false,
    // Sign the helpers explicitly with the app's identity and hardened runtime (they are nested Mach-Os outside Frameworks).
    binaries: [
      ...(helperBuilt ? ["Contents/Resources/autofill/FlintAutofill"] : []),
      ...(aiHelperBuilt ? ["Contents/Resources/ai/FlintIntelligence"] : []),
      ...(calendarHelperBuilt ? ["Contents/Resources/calendar/FlintCalendars"] : []),
    ],
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    notarize,
    artifactName: "Penfold-${version}-${arch}-mac.${ext}",
    // Install helper copies the browser extension to ~/Documents/Penfold Browser Extension, which macOS asks about once.
    extendInfo: {
      NSDocumentsFolderUsageDescription: "Penfold puts the browser extension in your Documents folder so you can load it in your browser.",
      NSCalendarsFullAccessUsageDescription: "Penfold shows the calendars on this Mac next to your mail, and adds or changes events when you ask it to.",
      NSCalendarsUsageDescription: "Penfold shows the calendars on this Mac next to your mail, and adds or changes events when you ask it to.",
      NSRemindersFullAccessUsageDescription: "Penfold shows your reminders in the calendar, and checks them off or adds them when you ask it to.",
      NSRemindersUsageDescription: "Penfold shows your reminders in the calendar, and checks them off or adds them when you ask it to.",
    },
  },
  // scripts/dist.sh --apple notarizes and staples the signed DMG after the build.
  dmg: { artifactName: "Penfold-${version}-${arch}.dmg", sign },
};
