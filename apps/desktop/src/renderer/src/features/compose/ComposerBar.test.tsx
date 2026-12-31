import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ComposerTools, RECEIPTS_ON } from "./ComposerBar";
import type { Fields } from "./useComposerSession";

const fields = { to: [], cc: [], bcc: [], subject: "", html: "", from: "me@x.io", accountId: "a", signatureId: null, track: true, remindAt: null, attachments: [] } as unknown as Fields;
const noop = () => undefined;
const props = (over: Partial<Parameters<typeof ComposerTools>[0]> = {}) => ({
  fields, templates: [], receiptsBlockedReason: null, aiOpen: false,
  onToggleAi: noop, proofreading: false, onProofread: () => undefined, onAttach: noop, onTemplate: noop, onRemind: noop, onSendLater: noop, onToggleTrack: noop, ...over,
});

describe("ComposerTools receipts toggle", () => {
  it("toggles when receipts can work", () => {
    const onToggleTrack = vi.fn();
    render(<ComposerTools {...props({ onToggleTrack })} />);
    fireEvent.click(screen.getByRole("button", { name: RECEIPTS_ON }));
    expect(onToggleTrack).toHaveBeenCalledTimes(1);
  });

  it("shows the reason as its label and ignores clicks when receipts are blocked", () => {
    const onToggleTrack = vi.fn();
    render(<ComposerTools {...props({ receiptsBlockedReason: "Receipts off: plain-text mode", onToggleTrack })} />);
    const btn = screen.getByRole("button", { name: "Receipts off: plain-text mode" });
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(btn);
    expect(onToggleTrack).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: RECEIPTS_ON })).toBeNull();
  });
});
