import type { MessageView } from "@flint/core";
import { flint } from "../../lib/api";
import type { useToast } from "../../ui";
import { openComposer } from "../compose/composerStore";

/** Opens a new message with the text and recipients of one already sent. */
export async function sendAgain(m: MessageView, toast: Pick<ReturnType<typeof useToast>, "show">): Promise<void> {
  try {
    const full = m.html === null && m.text === null ? await flint.getMessage(m.id) : m;
    const escaped = (full.text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const html = full.html ?? escaped.split("\n").map((line) => `<p>${line || "<br>"}</p>`).join("");
    const draft = await flint.createDraft({ mode: "new", accountId: full.accountId, to: full.to, subject: full.subject, html });
    if (full.cc.length) await flint.updateDraft(draft.id, { cc: full.cc });
    openComposer({ draftId: draft.id });
    if (full.attachments.some((a) => !a.inline)) toast.show({ message: "The attachments weren't copied. Add them again if you need them." });
  } catch {
    toast.show({ message: "Couldn't open a copy. Try again.", level: "error" });
  }
}
