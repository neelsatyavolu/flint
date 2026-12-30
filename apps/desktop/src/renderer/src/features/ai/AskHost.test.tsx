import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useInlineReply } from "../../state/inlineReply";
import { AskHost } from "./AskHost";

const lift = () => document.documentElement.style.getPropertyValue("--toast-lift");

afterEach(cleanup);

describe("AskHost", () => {
  it("raises toasts above the Send button while a reply is open", () => {
    render(<AskHost />);
    expect(lift()).toBe("");
    act(() => useInlineReply.getState().open({ threadId: 3, messageId: 7, mode: "reply" }));
    expect(lift()).toBe("88px");
    act(() => useInlineReply.getState().close());
    expect(lift()).toBe("");
  });
});
