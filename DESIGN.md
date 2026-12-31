# Penfold design system: "Quiet"

Penfold is a mail client people sit in for hours. Quiet means the mail is the only thing asking for attention: one typeface, neutral planes, few lines, people's faces, and one warm spark. This file replaces the earlier "Ledger" system and wins over `~/DESIGN.md` for this project. The website (`site/public`) follows it too: the same planes, ink buttons and Geist at larger sizes, and every picture is the app itself (`site/scripts/shots.mjs` retakes them all; run it when a pictured screen changes).

## 1. Principles

1. **People first.** Every sender has a picture or tinted initials. Mail someone is waiting on comes before mail that arrived later.
2. **The spark is rare.** `--accent` (orange) is for unread dots, the keyboard focus ring and Send. Everything else you can press is ink. If two things on a screen are orange and neither is an unread dot, one is wrong.
3. **Space before lines, lines before boxes.** Groups are set apart by space and a small heading. A hairline separates two things of the same kind (messages in a thread, settings rows). A filled well (`--plane-0`) marks something that is not mail text: a summary, an invitation, a code, a draft.
4. **Say it in words.** Main actions carry a label beside the icon. Icons stand alone only when they are universal (search, close, more) or space is short, and then they have a tooltip.
5. **One loudest thing per view.** A subject, a greeting or a page title.
6. **Nothing moves under the pointer.** Late content (summaries, quick replies, frames) lands in space reserved for it.
7. **Honest states.** Receipts, sync and AI show exactly what is known.

## 2. Color tokens

All colors live in `apps/desktop/src/renderer/src/styles/tokens.css`; components never use raw hex. iOS mirrors them in `Colors.xcassets` (checked by `TokenParityTests`). The system theme decides; dark is the fallback.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--plane-0` | `#111110` | `#F7F7F6` | Sidebar, and wells on the page |
| `--plane-1` / `--plane-2` | `#171716` | `#FFFFFF` | The page: list, reader, composer, settings |
| `--plane-3` | `#1F1F1D` | `#FFFFFF` | Floating layers and ghost buttons |
| `--deep` | `#0B0B0A` | `#171716` | Raw source wells, dark in both themes |
| `--fg` / `--fg-2` / `--fg-3` | ink, .76, .57 | ink, .74, .62 | Text, secondary text, meta. All AA on every plane |
| `--fg-4` | .30 | .32 | Disabled only |
| `--hover` / `--active` | .045 / .085 | .035 / .07 | Hover; selection and the current item |
| `--line` / `--line-strong` | .085 / .15 | .085 / .14 | Hairlines; borders of buttons, tiles and floating layers |
| `--field` | .20 | .20 | Input and select borders |
| `--primary` / `--primary-fg` | `#F1F1EE` / `#171716` | `#151514` / `#FFFFFF` | Ink buttons, toggles, checkboxes |
| `--accent` | `#FF7A4D` | `#CF3D0E` | The spark |
| `--link` | `#8AB4FF` | `#2158B8` | Hyperlinks inside mail and signatures, nowhere else |
| `--danger` / `--ok` / `--warn` | `#FF7F92` / `#5CC48E` / `#DDA844` | `#B51F45` / `#1A7048` / `#8A5E12` | State only, as text or a small mark, never a surface. Danger is crimson so it can't be read as the spark |

`tokens.test.ts` checks the contrast floors. Under `prefers-contrast: more`, secondary text, hover, borders and fields strengthen.

**Avatars** are the only other color: eight hues hashed from the address at `oklch(var(--avatar-l) var(--avatar-c) h)`, pale with dark initials in light, deep with light initials in dark.

## 3. Typography

One face, Geist, bundled. Geist Mono only where characters are copied or compared one by one: one-time and pairing codes, raw source, commands, hostnames. Times, counts and sizes are Geist with tabular figures.

| Role | Class | Size / line | Weight | Use |
|---|---|---|---|---|
| Display | `.t-display` | 32 / 40 | 600 | Home greeting, welcome |
| Subject | `.t-subject` | 26 / 32 | 600 | Reader |
| Compose subject | `.t-compose` | 22 / 30 | 600 | Composer |
| Title | `.t-title` | 20 / 28 | 600 | Pane titles |
| Headline small | `.t-headline-sm` | 17 / 24 | 600 | Dialogs, Settings pages |
| Prose | `.t-prose` | 15 / 24 | 400 | AI answers, catch-up |
| Message | `.t-message` | 14.5 / 22 | 400 | Mail text and the editor |
| Body | `.t-body` | 13.5 / 20 | 400 | UI text. 500 for buttons and nav, 600 for unread |
| Data, label | `.t-data`, `.t-label` | 12 / 16 | 400, 500 | Times and counts; group headings. Sentence case |

## 4. Layout

```
┌────────────┬──────────────────┬────────────────────────────────┐
│ sidebar    │ list             │ reader                         │
│ 248        │ 400 (320–560)    │ rest, 808px column centred     │
└────────────┴──────────────────┴────────────────────────────────┘
```

- Every pane has a 52px header that drags the window. No line under it.
- Panes are split by one `--line`. The sidebar collapses to a 56px icon rail, and does so by itself in narrow windows. The smallest window is 960 × 600.
- Spacing: 4 · 8 · 12 · 16 · 20 · 24 · 32 · 48. Groups on a page sit 40 apart.
- Radius: 7 (`--r-control`) for controls, rows and nav items; 12 (`--r-card`) for wells and floating layers; round for avatars, dots, toggles and quick replies.
- `--shadow` only on layers that float: menus, popovers, dialogs, toasts, the palette, Ask.

## 5. Screens

**Sidebar.** The mark and "Penfold" at the top, beside the window buttons; in full screen they move to the left edge, and the icon rail leaves them out. Icon and label on every row, count at right. Home, Inbox (accounts under it), Pins, Snoozed, Drafts, Sent, Trash. Agent activity moves up when an agent waits for approval. Then Projects. More comes after them, so opening it never pushes them away: Scheduled, Archive, Spam, Blocked, Read receipts, Agent activity, and one closed row per account that opens to its folders. Then Recents. Ask Penfold and Settings stay at the bottom. More opens when mail is dragged over it, so everything in it remains a drop target.

**List.** 64px rows, two lines: sender and time; subject with the message text after it. 36px picture, unread dot at its left, account color as a small dot on the picture. Trailing marks are limited to what changes a decision: an event's time, a code, the message count. Hover shows a checkbox over the picture and the four quick actions over the time. Filters, Focused inbox and selection share one menu.

**Needs you.** At the top of the inbox, up to five recent conversations where someone asked something and nobody has answered. Found locally, without AI. Date groups follow.

**Reader.** Archive, Snooze, Move and Trash are labelled at left; Reply and More at right. Subject, then, only for long conversations and long mail from people, a two-line summary well, then the messages as one page with hairlines between them. Three or more older messages fold into "Show N earlier messages". The thread ends with quick replies and a "Reply to …" bar. Any message can be answered from its own menu.

**Composer.** Titled header; To, Subject, text; tools at the bottom left, account and Send at the bottom right. The inline reply uses the same toolbar.

**Proofread.** The text corrects itself where it stands; there is no second copy to compare. While it is read, light crosses the paragraphs. Then the fixes land one by one down the page, all within about a second: the old word lifts off and blurs away, the new one comes into focus on a soft accent tint that dies down to a thin line. One bar above the tools counts them and offers Undo all and Keep. Click a fixed word to see what it was and put it back. Only the words that changed are touched, so bold, links and line breaks stay. The marks are never part of the mail. Sending or closing lands what is left at once.

**Home.** Greeting, date, and the brief's opening sentence (without AI: who is waiting). Then approvals, Right now (the brief: Needs you, Coming up, Worth knowing, each line with its sender's picture), Today, Needs reply, unread mail from people, pinned, awaiting reply, receipts and drafts. Blocks with nothing in them don't show, and a conversation shows once: in the brief, else under Needs reply, else under Unread. An automatic update replaces the brief when it is whole; only a refresh by hand shows it being written.

**Nothing to do.** When nothing needs the user, Home is a full photo with the date, the greeting and "Nothing needs you right now." centered near its top, and the credit at its foot. Photos are calm, wide and 3840px, three each for dawn, day, dusk and night, and ship with the app. Each says which ink (black or white) its top and foot carry; a wash of the opposite tone sits behind the words only as strong as 4.5:1 needs. Pinned mail and drafts wait behind one quiet button. The same photos are an optional background for the usual Home.

**Update card.** Bottom right, 328px, over everything but dialogs: mark, "Downloading Penfold 1.4.0", amount and percent in tabular figures, a 4px bar. Then "is ready" with What's new and Restart now. It can always be closed. Toasts move up to make room.

**Translation.** Translated words replace the originals in the message itself, piece by piece, coming into focus as they land; layout, links, pictures and buttons stay. One quiet line under the subject says "Translated from Japanese" with a button to show the original.

**Settings and lists.** The section list is grouped: App, Mail, Connections, Penfold. A 720–760px column. A page's one main action sits at the right of its title. Long explanations and rarely used options fold behind a line with a chevron. Settings rows: icon, title, one-line explanation, control. Row lines are `--line`; groups are separated by space.

**Adding an account.** One list of providers, each with its own logo in full color on a white tile, then a line, then Send-only address. The only place other companies' colors appear. One step shows at a time, with a back arrow by the title, and the first-run page uses the same list under the mark.

**Agent activity.** A 720px column, date labels, no lines between rows. A row is 38px: an icon for the kind of action, what happened, the agent's name in `--fg-3` right after it, the time at right. What only read mail is `--fg-2`, what changed it `--fg`. Only Failed and Denied get a word. A run of reads folds into one row with a chevron. A send waiting for approval leads the page as the letter itself: recipient, subject, text, then Deny and an ink "Approve and send" at the bottom right.

**Read receipts.** The same column, with rows like the mail list: picture (two overlap for several people), names over the subject, then "Opened Tue" or "Opened by 2 of 3" over when it was sent. Green only once read. A row opens to a well with each person once, what was seen of them under their name, and Open conversation.

**Empty and error states.** One plain line in `--fg-3` and at most one ghost button.

**Clean view.** Formatted mail is shown as its content in Penfold's own type: headings 20/26 and 15.5/22 at 600, text 14.5/22, tables with hairlines only, amounts right-aligned in tabular figures, one filled button per message and the rest outlined, pictures at 6px radius and at most 420px tall. The structure stays, drawn our way: a sender's designed mail sits in one card (hairline, 12px radius), with their icon and name on a small line above it; a logo or thumbnail stays beside its title (48px tile); short lines over a title or a fact are 12.5px in `--fg-2`; lines between parts stay; ticks and dots stand in their own column and keep green, amber or red; a tinted or bordered box becomes a well; a status becomes a capsule; grey text stays grey. The sender's fonts, fills, banners and wordmark logos go, and so do decorative icons. Legal text folds under "Unsubscribe and sender details". Nothing readable may go missing: if a word with a digit, a link, or more than one word in a hundred would, the message keeps its own design, as do picture mail, image maps and charts. "Show original" sits under every designed message and is remembered per sender. Replies, forwards and printing use the original.

**Calendar.** Month, week, day and list, with the calendars and a small month at the side. Each calendar has one of ten colors (`CalendarList.tsx`). The color tints an event's fill and its dot, and never colors text. The fill also says where the event stands: solid when you go, a dashed edge while an invitation waits, stripes for maybe, struck through once declined. Today is a filled `--primary` number; the time now is one thin line. Hours are tabular. A click on empty time opens the event card, and a drag moves or stretches an event in 15-minute steps. When a column is too narrow for the time, the time goes and the title stays.

**Event card.** A new event, or an edit, is one card in the middle of the window, and in a window of its own over the middle of the menu bar panel, wider than the panel. One line to type in at 21/28, read as it is typed: "Coffee with Alex friday 3pm at Blue Bottle /Work". Chips under it fill in from the line. A dashed chip is empty or assumed, a filled one is set, and a chip set by hand wins over the line. Day, time, repeat and alert open a small picker; place, guests and notes open one field in the card. No stacked form fields.

**Reminder bar.** Before an event, over any app, in the middle of the screen's bottom edge: 520 by 60, 14px corners. The time left in 12px over the title at 14.5/20 semibold, then snooze, copy link, an ink Join, fold and close at 32px. Snooze replaces the bar's contents; it never opens a menu. It folds to a 148 by 34 pill and returns when the event starts. The soonest event is on top. It rises 40px on the spring and sinks away. Behind it the bottom 190px of the screen blur, whole up to the bar's middle and fading out above (`main/calendar/soften.ts`), and two soft notes sound once (`lib/chime.ts`). Folded, nothing is blurred.

**Event details.** One layout in the Calendar page's side panel and in the menu bar. Title at 17/23, the calendar as a chip, the day and the time on lines of their own with the length in `--fg-3`. Then hairlines between: the call as one tile (ink when it is about to start) with Going? under it; place, guests with their answer as a small mark, notes and alerts. What can be done sits in a row at the bottom, delete apart on the right. In the menu bar it is a 320px card in its own window beside the panel, 16px corners, with an arrow at the event's row; it grows out of that row. Solid, never see-through: the text has to read over any wallpaper.

**Menu bar panel.** 344px. The month name (it folds the month to a week), arrows, new, search and settings on one line; the month with up to three dots a day; a greeting card with one line about the day; invitations with Yes / Maybe / No; filters; then the days under small spaced capitals, with hairlines between. An event there is a 3px bar in its calendar's color, the time in 11px Geist Mono, then the title at 14/20. Two or more all-day events fold into one line. Every part can be turned off, and all calendar settings open inside the panel. The menu bar icon is a calendar page with today's number, 22 by 18 points: a 1.25pt outline, a faint header strip and the number in the bold system font (`DayIcon.tsx`, `main/calendar/tray-icon.ts`), or the mark. The meeting alert window is one card: title, time, Join, Later. All of it is off until chosen in Settings → Calendars.

**Time moves sideways.** Another month or day comes in from the side it lies on, in the month, the lists and the grid. The chosen day's square glides to the next one, and a folding month slides behind the chosen week.

**Project categories.** A sorted project groups its list by category in place of dates. A subcategory follows its category in the same label, "Dining / Kyoto", the category one step darker. Mail the AI has not read yet comes first under "Not sorted yet". One quiet line under the header says when sorting runs or is stuck. Drag conversations onto any part of a category to file them there: it gets one outline around its heading and rows, and a dashed "New category" strip waits at the bottom. The same categories lead the Move picker. A heading's "…" (on hover) or right-click renames it.

**First run.** Two halves until there is an inbox: the page on the left (420px column), one of Home's photos for the time of day on the right, inset 12px with a 16px radius. Welcome shows the providers as tiles, Google across the top. Sign-in steps say how to get an app password, one action per line. "You're in" shows the mail arriving and the few settings worth choosing now; every one is optional, lives in Settings too, and Open inbox stays in reach. Preview it with `?fresh`.

## 6. Icons

Lucide, 16–17px, stroke 1.5–1.75, `--fg-2`, `--fg` when current. Never filled, never colored except for state.

**The mark.** An envelope whose flap is a pen nib: the body in `--fg`, the nib in `--accent`. Penfold is named after John Penfold's Victorian pillar box. At 24px and below the gap widens and the nib loses its slit. `ui/FlintMark.tsx` in the app, `apps/desktop/build/icon.svg` for the icon, `site/public/favicon.svg` on the site and `FlintMark` in the iPhone app. Don't recolor it, outline it or put it on a tint.

## 7. Motion

Things move from where they were to where they are, so motion always says what happened. It lives in `lib/motion`.

- **One spring.** Anything that moves uses `--spring` over `--dur-spring` (420ms, about 1.5% past its target). Color stays at 150ms with `--ease` and never springs.
- **Things come from somewhere.** A composer unfolds from what opened it and shrinks into its chip. A reply grows out of the reply bar. Menus and popovers grow from their trigger. A conversation arrives from the side of the list it sits on.
- **Things go somewhere.** Leaving takes 130–220ms. `leaveRef` animates a lifeless copy, so focus, keys and clicks never wait.
- **One highlight.** The current sidebar row, tab and segment share one fill that glides (`useGlide`).
- **Lists.** The first list comes in row by row, capped at 12 steps. Switching to another list moves nothing: the old rows fade out over 160ms, the new ones fade in over 340ms starting 90ms later, all together, and a row both lists have in the same spot never blinks. A row that leaves slides out, then the rows below close the gap. The last row leaves the same way before the empty state fades in, and an emptied category goes back to the inbox. A refresh never restarts a row that is already moving. Nothing runs while scrolling, while typing in search, or when j or k is held.
- **Time stands still.** Going to another day, week or month swaps the events where they are. Only the small month grid slides, inside its frame.
- **Small and calm.** An entrance starts no more than 16px away and no smaller than 0.95 (small chips and check marks may start smaller), and fades in within its first third. No blur on panels: it costs the most to draw and reads as a flicker.
- **Limits.** Move with `translate`, `scale`, `opacity` and `clip-path`. Never put a CSS transition on a virtualized row. No loops except loading.

Loading is flat blocks that breathe. All of it stops under Reduce Motion: things appear in their final place.

## 8. Voice

Plain and short, sentence case, no exclamation marks. Buttons are verbs. Errors say what happened and what to do: "Couldn't archive. Try again."

## 9. Don'ts

- Orange on anything but unread, focus, Send and the mark.
- Colored left borders, gradients, glass, glow.
- Two rules in a row, or a rule directly under a heading.
- A second typeface, uppercase labels, letterspacing.
- Unlabelled icons for destructive or unfamiliar actions.
- Content that covers mail, or that pushes it down after it is on screen.

## 10. iPhone and iPad

Same rules, larger and closer to the thumb. The code is in `apps/ios/App/Theme`.

**On-device AI.** The summary is a `--plane-0` card under the subject that folds to its label. Suggested replies are outlined pills in one scrolling row above the reply bar; a tap opens the draft, never sends. Both show only once the answer is there: no placeholder.

- **Type.** Body 15, sender and message 16, bar title 17, list and conversation title 24, setup title 30, labels and times 13. Every size follows the system text size.
- **Space.** 20pt gutter, 44pt touch targets, 68pt rows (54 compact), corners 10 for controls and 14 for wells. Buttons at the bottom of a screen are capsules.
- **List.** A 40pt picture, then sender and time, then subject with the start of the message after it. No lines between rows. "Needs you" comes first, five at most, decided on the phone. Search and Compose sit at the bottom. Filters are in the menu, and one that is on shows as a chip that turns it off.
- **Mailboxes.** Inbox with each account under it, Pins, Snoozed, Drafts, Sent. More unfolds the rest. Settings stays at the bottom.
- **Conversation.** One page with a hairline between messages. Three or more folded messages at the top hide behind one line. The bar at the bottom says who the reply goes to.
- **Writing.** Send, attach and send later are at the top; formatting and the rest sit above the keyboard. Send is the only orange button.
- **Bars.** Opaque, no line under them, no system glass.
- **Motion.** `flintSpring` for what moves, `flintAnimation` for color. Both stop under Reduce Motion.
