import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Draft, MessageView } from "@flint/core";
import { MessageItem, hasSingleRecipient } from "./MessageItem";
import { Reader, ReplyBar, foldedCount, replyRecipients, focusIsBusy, inboxThreadIdsFrom } from "./Reader";
import { navStore } from "../../state/nav";
import { DraftCard, draftPreviewText, ServerDraftCard } from "./DraftCard";
import { FrameGateContext } from "./frameGate";
import { ToastProvider } from "../../ui";
import { AppContext, type AppData } from "../../state/AppContext";
import { defaultSettings } from "../../mock/fixtures";
import { useInlineReply } from "../../state/inlineReply";
import { FlintError } from "@flint/core/types";
import { flint } from "../../lib/api";

vi.mock("./useThread", () => ({ useThread: () => ({ thread: undefined, error: undefined, refetch: () => undefined }) }));
vi.mock("./ReaderToolbar", () => ({ ReaderToolbar: () => null }));
vi.mock("../../lib/avatarImages", () => ({ useAvatarImage: () => null }));
vi.mock("../../lib/api", () => ({ flint: { getDraft: vi.fn(), deleteDraft: vi.fn(), openServerDraft: vi.fn(), deleteServerDraft: vi.fn(), sendDraft: vi.fn(), markRead: vi.fn(), blockSender: vi.fn(), unsubscribe: vi.fn(), subscribe: vi.fn(() => () => {}) } }));

const addr = (name: string, address: string) => ({ name, address });
const msg = (over: Partial<MessageView> = {}): MessageView => ({
  id: 7, accountId: "a1", threadId: 3, messageId: "<a@x>", from: [addr("Carla Mendes", "carla@school.org")], to: [addr("Alex", "alex@me.dev"), addr("Rodney", "r@x.com")],
  cc: [addr("Priya", "p@x.com"), addr("Tomas", "t@x.com")], bcc: [], replyTo: [], subject: "Hi", date: Date.UTC(2026, 9, 23, 20, 43), seen: true, pinned: false,
  isFromMe: false, snippet: "snip", html: null, text: "Hello there", bodyLoaded: true, remoteImages: "allowed", hasTrackers: false, attachments: [], unsubscribe: null, receipt: null, ...over,
});
const app = { settings: defaultSettings(), updateSettings: async () => defaultSettings(), accounts: [], refreshAccounts: () => undefined, sidebar: undefined, narrow: false, selfAddresses: ["alex@me.dev"] } as unknown as AppData;
const wrap = (ui: React.ReactElement) => render(<ToastProvider><AppContext.Provider value={app}>{ui}</AppContext.Provider></ToastProvider>);
const props = { expanded: true, selfAddresses: ["alex@me.dev"], onToggle: vi.fn(), onUpdated: vi.fn(), now: Date.UTC(2026, 9, 25) };

beforeEach(() => useInlineReply.getState().close());

describe("ReplyBar", () => {
  it("replies to the sender, and offers Reply all when others are on the message", () => {
    wrap(<ReplyBar message={msg()} selfAddresses={["alex@me.dev"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Reply to Carla Mendes" }));
    expect(useInlineReply.getState().request).toMatchObject({ threadId: 3, messageId: 7, mode: "reply" });
    fireEvent.click(screen.getByRole("button", { name: "Reply all" }));
    expect(useInlineReply.getState().request?.mode).toBe("replyAll");
    fireEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(useInlineReply.getState().request?.mode).toBe("forward");
  });
  it("leaves out Reply all when it would do the same as Reply", () => {
    const m = msg({ to: [addr("Alex", "alex@me.dev")], cc: [] });
    expect(hasSingleRecipient(m, ["alex@me.dev"])).toBe(true);
    wrap(<ReplyBar message={m} selfAddresses={["alex@me.dev"]} />);
    expect(screen.queryByRole("button", { name: "Reply all" })).toBeNull();
  });
});

describe("replyRecipients", () => {
  const me = ["alex@me.dev"];
  it("names who the reply really goes to: Reply-To before From", () => {
    const m = msg({ replyTo: [addr("Support", "support@x.com")] });
    expect(replyRecipients(m, me).map((a) => a.address)).toEqual(["support@x.com"]);
    wrap(<ReplyBar message={m} selfAddresses={me} />);
    expect(screen.getByRole("button", { name: "Reply to Support" })).toBeTruthy();
  });
  it("counts everyone a sent message went to, without you", () => {
    const m = msg({ isFromMe: true, to: [addr("Alex", "alex@me.dev"), addr("Ann", "ann@x.com"), addr("Bo", "bo@x.com")] });
    wrap(<ReplyBar message={m} selfAddresses={me} />);
    expect(screen.getByRole("button", { name: "Reply to Ann and 1 more" })).toBeTruthy();
  });
});

describe("foldedCount", () => {
  const thread = [1, 2, 3, 4].map((id) => msg({ id }));
  it("folds the older messages that open collapsed", () => expect(foldedCount(thread, new Set([4]))).toBe(3));
  it("keeps one or two as rows", () => expect(foldedCount(thread.slice(1), new Set([4]))).toBe(0));
  it("stops at the visit's fold end, and lets out a message that turns unread above it", () => {
    expect(foldedCount(thread, new Set(), 4)).toBe(3);
    expect(foldedCount(thread.map((m) => (m.id === 2 ? { ...m, seen: false } : m)), new Set([4]), 4)).toBe(0);
  });
  it("never folds an unread message", () => expect(foldedCount([msg({ id: 1 }), msg({ id: 2, seen: false }), ...thread.slice(2)], new Set([4]))).toBe(0));
});

describe("MessageItem card", () => {
  it("shows 'to Name +N' and lists everyone in the popover", () => {
    wrap(<MessageItem message={msg()} {...props} />);
    const btn = screen.getByRole("button", { name: /Recipients: me and 3 more/ });
    expect(btn.textContent).toBe("me +3");
    fireEvent.click(btn);
    expect(screen.getByText("tomas@x.com".replace("tomas", "t"))).toBeTruthy();
    expect(screen.getByText("carla@school.org")).toBeTruthy();
  });
  it("answers any message from its own menu", () => {
    wrap(<MessageItem message={msg()} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Reply all/ }));
    expect(useInlineReply.getState().request).toMatchObject({ threadId: 3, messageId: 7, mode: "replyAll" });
  });
  it("offers Show original once the ... menu is opened on adapted dark mail", () => {
    document.documentElement.setAttribute("data-theme", "dark");
    try {
      wrap(<MessageItem message={msg({ html: '<div style="background:#ffffff;color:#111111">Hi</div>' })} {...props} />);
      fireEvent.pointerDown(screen.getByRole("button", { name: "More" }));
      fireEvent.click(screen.getByRole("button", { name: "More" }));
      expect(screen.getByRole("menuitem", { name: "Show original" })).toBeTruthy();
    } finally {
      document.documentElement.removeAttribute("data-theme");
    }
  });
  it("collapses to a one-line row", () => {
    wrap(<MessageItem message={msg()} {...props} expanded={false} />);
    expect(screen.getByText("snip")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Forward/ })).toBeNull();
  });
});

describe("DraftCard", () => {
  const draft = { id: 5, accountId: "a1", from: "alex@me.dev", mode: "reply", sourceMessageId: 7, threadId: 3, to: [addr("Carla Mendes", "carla@school.org")], cc: [], bcc: [], subject: "Re: Hi", html: "<p>Thanks, see you</p><p>Alex</p>", quotedHtml: "", attachments: [] } as unknown as Draft;
  it("renders the tag, recipient and Delete / Edit / Send", async () => {
    vi.mocked(flint.getDraft).mockResolvedValue(draft);
    const del = vi.mocked(flint.deleteDraft).mockResolvedValue(undefined);
    const changed = vi.fn();
    wrap(<DraftCard draftId={5} threadId={3} messageId={7} reloadKey={0} onChanged={changed} />);
    await waitFor(() => expect(screen.getByText("Draft")).toBeTruthy());
    expect(screen.getByText("Carla Mendes")).toBeTruthy();
    expect(screen.getByText(/Thanks, see you/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(useInlineReply.getState().request).toMatchObject({ threadId: 3, messageId: 7, mode: "reply", draftId: 5 });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); });
    expect(del).toHaveBeenCalledWith(5);
    expect(changed).toHaveBeenCalled();
  });
  it("opens a draft that is only on the server, and says so when it is gone", async () => {
    const info = { messageId: 40, from: "alex@me.dev", to: [addr("Carla Mendes", "carla@school.org")], snippet: "Started on the phone" };
    const changed = vi.fn();
    wrap(<ServerDraftCard info={info} accountId="a1" threadId={3} messageId={7} onChanged={changed} />);
    expect(screen.getByText("Started on the phone")).toBeTruthy();
    vi.mocked(flint.openServerDraft).mockRejectedValueOnce(new FlintError("not_found", "That draft was already sent or deleted."));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Edit" })); });
    expect(screen.getByText("That draft was already sent or deleted.")).toBeTruthy();
    vi.mocked(flint.openServerDraft).mockResolvedValueOnce({ ...draft, id: 9 });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Edit" })); });
    expect(useInlineReply.getState().request).toMatchObject({ threadId: 3, messageId: 7, mode: "reply", draftId: 9 });
    expect(changed).toHaveBeenCalledTimes(2);
  });
  it("holds the thread's reveal until the draft has loaded, then lets it go", async () => {
    let resolve: (d: Draft) => void = () => undefined;
    vi.mocked(flint.getDraft).mockReturnValue(new Promise<Draft>((r) => (resolve = r)));
    const ended = vi.fn();
    const begin = vi.fn(() => ended);
    wrap(
      <FrameGateContext.Provider value={{ begin }}>
        <DraftCard draftId={5} threadId={3} messageId={7} reloadKey={0} onChanged={vi.fn()} />
      </FrameGateContext.Provider>,
    );
    expect(begin).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
    await act(async () => resolve(draft));
    expect(ended).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Draft")).toBeTruthy();
  });
  it("lets the reveal go when the draft cannot be loaded", async () => {
    vi.mocked(flint.getDraft).mockRejectedValue(new Error("gone"));
    const ended = vi.fn();
    wrap(
      <FrameGateContext.Provider value={{ begin: () => ended }}>
        <DraftCard draftId={5} threadId={3} messageId={7} reloadKey={0} onChanged={vi.fn()} />
      </FrameGateContext.Provider>,
    );
    await waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Draft")).toBeNull();
  });
  it("turns draft HTML into plain preview text", () => {
    expect(draftPreviewText("<p>One</p><p>Two<br>three</p>")).toBe("One\nTwo\nthree");
  });
});

describe("focusIsBusy", () => {
  it("keeps focus in the conversation list, so arrowing through it doesn't jump to the reader", () => {
    const { container } = render(<div><div role="listbox" tabIndex={0} /><button type="button">Elsewhere</button></div>);
    (container.querySelector("[role='listbox']") as HTMLElement).focus();
    expect(focusIsBusy()).toBe(true);
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    expect(focusIsBusy()).toBe(false);
  });
});

describe("inboxThreadIdsFrom", () => {
  it("pages past the first 200 so Also archive these gets every conversation", async () => {
    const listThreads = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: 1 }, { id: 2 }], nextCursor: "c2" })
      .mockResolvedValueOnce({ items: [{ id: 3 }], nextCursor: null });
    expect(await inboxThreadIdsFrom("news@x.com", { listThreads })).toEqual([1, 2, 3]);
    expect(listThreads).toHaveBeenCalledTimes(2);
    expect(listThreads.mock.calls[0]?.[0]).toMatchObject({ search: "from:news@x.com in:inbox" });
    expect(listThreads.mock.calls[0]?.[0]).not.toHaveProperty("cursor");
    expect(listThreads.mock.calls[1]?.[0]).toMatchObject({ cursor: "c2" });
  });
});

describe("Reader reply dock across threads", () => {
  it("ends the open reply when another thread is opened, so returning does not start a second draft", () => {
    navStore.setState({ openId: 3 });
    useInlineReply.getState().open({ threadId: 3, messageId: 7, mode: "reply" });
    useInlineReply.getState().setLiveDraft(11);
    wrap(<Reader />);
    expect(useInlineReply.getState().request).not.toBeNull();
    act(() => navStore.setState({ openId: 4 }));
    expect(useInlineReply.getState().request).toBeNull();
    expect(useInlineReply.getState().liveDraftId).toBeNull();
    act(() => navStore.setState({ openId: 3 }));
    expect(useInlineReply.getState().request).toBeNull();
  });
});
