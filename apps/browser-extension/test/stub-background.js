// TEST ONLY. Replaces dist/chromium/background.js in a temp copy so a real browser can load the built extension
// without the native host. Never copied into dist/.
const codes = [
  { id: "t1", code: "530331", service: "KAYAK", senderDomain: "kayak.com", receivedAt: Date.now() },
  { id: "t2", code: "X67-UJK", service: "Slack", senderDomain: "slack.com", receivedAt: Date.now() - 1000 },
];
// Pages whose URL ends in "late" get no codes for their first 3 seconds, like a code mail still on its way.
const firstAsked = new Map();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender.tab) return;
  if (message && message.kind === "flint.codes.list") {
    const late = (sender.url ?? sender.tab.url ?? "").endsWith("late");
    if (late && !firstAsked.has(sender.tab.id)) firstAsked.set(sender.tab.id, Date.now());
    sendResponse({ ok: true, codes: late && Date.now() - firstAsked.get(sender.tab.id) < 3000 ? [] : codes });
  }
  else if (message && message.kind === "flint.codes.used") sendResponse({ ok: true });
});
