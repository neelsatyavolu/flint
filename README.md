# Penfold

A free, open-source mail and calendar app for macOS. It has a calendar built in, runs its AI on your Mac or on the ChatGPT or Grok subscription you already pay for, has read receipts that only count real opens, and includes a `penfold` command so local agents can read and act on your mail.

Website: [penfoldmail.com](https://penfoldmail.com)

## Install

Download the DMG for your Mac from the [latest release](https://github.com/neelsatyavolu/penfold/releases/latest): `Penfold-arm64.dmg` for Apple silicon, `Penfold-x64.dmg` for Intel. Builds are signed with a Developer ID and notarized by Apple.

Penfold updates itself. It checks GitHub Releases at launch and every hour, downloads new versions in the background with a small progress card in the corner, and asks before restarting. **Penfold → Check for Updates** checks right away.

## What it does

- **Accounts.** Gmail through Google sign-in (no setup) or an app password, Proton Mail through Proton Mail Bridge, and iCloud, Outlook, Fastmail or any IMAP/SMTP server. Settings are filled in automatically for most providers.
- **Smart inbox.** Mail from people comes first. Notifications and newsletters are grouped into bundles. Pins, snooze, send later, undo send, follow-up reminders, mute, rules and templates.
- **Signatures.** Per-account defaults for new mail and replies, one signature shared by several accounts, and a one-click import of your signatures from Spark.
- **Calendar.** Month, week, day and list views of your Google and CalDAV (iCloud, Fastmail) calendars and the ones in the Mac's Calendar app. Create, move and repeat events, invite people, add a Meet link, and answer invitations. An optional menu bar panel (Settings → Calendars) shows the month, today's events and waiting invitations, counts down to the next meeting and joins it with ⌘⇧J. macOS doesn't let apps invite people on calendars that exist only in the Calendar app, so inviting needs an account connected in Penfold.
- **Calendar invitations.** A clean card for Google, Outlook, iCloud and Zoom invites: time in your zone, repeats, Join for Meet/Zoom/Teams, guests and their answers, conflicts, and clear Updated and Cancelled states. Yes / Maybe / No updates your calendar through Google Calendar or CalDAV (iCloud, Fastmail, others), whichever account your mail arrives on, and otherwise emails a standard reply to the organizer. Settings → Calendars adds calendars separately from mail accounts.
- **Verification codes.** Sign-in codes in new mail show as a banner, a list chip and a notification with Copy. With Accessibility turned on, Penfold suggests the code next to the code field in any app or browser and types it for you (Control+Option+V, which you can change, types the newest code). Codes stay in memory for 10 minutes and are never saved. An optional browser extension is under Settings → Verification codes → Advanced.
- **Read receipts.** Each recipient gets their own copy with a private marker. The receipts service drops opens it can't trust: Apple Mail Privacy Protection prefetches, security scanners, bots, your own opens and repeats. Apple prefetches show as "can't be known", never as "opened". Your Sent folder keeps one clean copy.
- **+AI.** Summaries, reply drafts, rewrites, translation, project categories and questions about your inbox. Choose the model built into macOS (Apple Intelligence, on macOS 26 or later), where no mail leaves your Mac and nothing needs downloading, or your own ChatGPT (Codex) or Grok account via [shared-ai-auth](https://github.com/neelsatyavolu/shared-ai-auth). Penfold charges nothing. Once one of them is chosen, opening a thread asks it for three quick replies and, on threads with three or more messages or 300+ words, a summary card; both can be turned off in Settings → +AI. A thread that is clearly in another language is translated when you open it, which you can turn off in Settings → +AI → Translation. Home also keeps a short brief of what needs you up to date as mail arrives; you can turn that off on the card. Otherwise Penfold sends nothing to an AI provider unless you use an AI feature. The Needs reply list on Home is worked out on your Mac and works without +AI.
- **Command palette.** ⌘K finds commands, mail, people, folders and settings, with nested pages for snooze, move, theme and more.
- **Agents.** The `penfold` command (Settings → Agents → Install) lets local agents list, read, search, draft, archive, snooze and send. Every call shows up in Agent Activity, and sending waits for your approval unless you allow it. **Skill for AI agents** (same page) adds a `penfold` [Agent Skill](https://agentskills.io) to Claude Code, Codex, Gemini CLI, Copilot CLI, OpenCode, Grok, Cursor, Factory and Antigravity, so they know the commands without being told. Settings → Agents also has an extension and skill for Claude Desktop (`apps/claude-desktop`).

```sh
penfold list --view inbox
penfold search "from:carla has:attachment"
penfold read 4821
penfold reply 4821 --body "Thanks, that works."
```

## Privacy

Mail is cached in a local SQLite database on your Mac. Penfold connects to your mail servers, to `flintr.xanom.co` only for read receipts you send (it stores message tokens and hashed, never raw, IP addresses), and to an AI provider only when you use an AI feature or, with a provider connected, for the quick replies and summaries on threads you open and the automatic brief on Home, which you can turn off there. With the model built into macOS, none of that leaves your Mac. The receipts service is in `services/receipts`; you can deploy your own and point Settings → Read Receipts at it. See the [privacy policy](https://penfoldmail.com/privacy).

## Build from source

Requires Node 22.5+ and pnpm 10.

```sh
pnpm install
pnpm dev            # run the app with hot reload
pnpm test           # unit and integration tests
scripts/dist.sh     # unsigned .app, .dmg and .zip in apps/desktop/release
```

Layout: `packages/core` (sync, storage, receipts, AI, agent API), `apps/desktop` (Electron + React), `apps/cli` (the `penfold` command), `apps/autofill-helper` (the Swift helper that types verification codes), `apps/browser-extension` (the optional codes extension), `apps/ios` (an iOS app, in development and not yet released; notes in `docs/ios`), `services/receipts` (Cloudflare Worker + D1), `site` (penfoldmail.com). `docs/SPEC.md` describes behavior and architecture; `DESIGN.md` is the visual system.

Releases: bump the version in `apps/desktop/package.json` and `AboutSection.tsx`, commit, then run `scripts/release.sh`. It signs and notarizes with credentials from 1Password and publishes the GitHub release the updater reads.

## License

[MIT](LICENSE)
