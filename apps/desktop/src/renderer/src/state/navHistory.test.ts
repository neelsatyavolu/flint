import { beforeEach, describe, expect, it } from "vitest";
import { navStore } from "./nav";
import { travel, useNavHistory } from "./navHistory";

const go = (view: "inbox" | "sent" | "drafts") => navStore.getState().go({ view });
const view = () => navStore.getState().view;

describe("Back and Forward", () => {
  beforeEach(() => { go("inbox"); useNavHistory.setState({ back: [], forward: [] }); });

  it("retraces the mailboxes visited, both ways", () => {
    go("sent"); go("drafts");
    expect([travel("back"), view()]).toEqual([true, "sent"]);
    expect([travel("back"), view()]).toEqual([true, "inbox"]);
    expect([travel("back"), view()]).toEqual([false, "inbox"]);
    expect([travel("forward"), view()]).toEqual([true, "sent"]);
  });

  it("forgets Forward once the user goes somewhere new", () => {
    go("sent"); travel("back"); go("drafts");
    expect(travel("forward")).toBe(false);
    expect([travel("back"), view()]).toEqual([true, "inbox"]);
  });

  it("counts an opened bundle as a place, and staying put as none", () => {
    navStore.getState().openCategory("newsletters");
    navStore.getState().openThread(4);
    go("sent");
    travel("back");
    expect(navStore.getState().category).toBe("newsletters");
  });
});
