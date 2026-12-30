type Address = { name: string; address: string };
/** What a mailto link asks for, ready for a new message. `html` is the link's plain text, escaped. */
export type MailtoMessage = { to: Address[]; cc: Address[]; bcc: Address[]; subject: string; html: string };

const MAX_LINK = 100_000;
const MAX_ADDRESSES = 100;
const MAX_SUBJECT = 998;
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

const addresses = (values: string[]): Address[] =>
  values.flatMap((v) => v.split(",")).map((a) => a.trim()).filter((a) => a.length >= 3 && a.length < 320 && a.includes("@")).slice(0, MAX_ADDRESSES).map((address) => ({ name: "", address }));

/** A mailto: link (RFC 6068), or null when it is another scheme, malformed or empty. Other fields, such as attachments, are ignored. */
export function parseMailto(url: string): MailtoMessage | null {
  if (!/^mailto:/i.test(url) || url.length > MAX_LINK) return null;
  const rest = url.slice("mailto:".length);
  const cut = rest.indexOf("?");
  try {
    // Not URLSearchParams: in a mailto link "+" is a plus, not a space.
    const fields = (cut < 0 ? "" : rest.slice(cut + 1)).split("&").map((f) => {
      const eq = f.indexOf("=");
      return eq < 0 ? { key: "", value: "" } : { key: f.slice(0, eq).toLowerCase(), value: decodeURIComponent(f.slice(eq + 1)) };
    });
    const all = (key: string): string[] => fields.filter((f) => f.key === key).map((f) => f.value);
    const message = {
      to: addresses([decodeURIComponent(cut < 0 ? rest : rest.slice(0, cut)), ...all("to")]),
      cc: addresses(all("cc")),
      bcc: addresses(all("bcc")),
      subject: (all("subject")[0] ?? "").replace(/[\r\n]+/g, " ").slice(0, MAX_SUBJECT),
      html: all("body").join("\n").replace(/[&<>"]/g, (c) => ESCAPES[c]!).replace(/\r\n|\r|\n/g, "<br>"),
    };
    return message.to.length || message.cc.length || message.bcc.length || message.subject || message.html ? message : null;
  } catch {
    return null;
  }
}
