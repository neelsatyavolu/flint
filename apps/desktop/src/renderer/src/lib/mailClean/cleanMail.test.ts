import { describe, expect, it } from "vitest";
import { JAPAN_THREADS } from "../../mock/japan";
import { cleanMail } from "./index";

const clean = (html: string): string => {
  const r = cleanMail(html);
  if (r.html === null) throw new Error(`kept original: ${r.reason}`);
  return r.html;
};
const dom = (html: string) => new DOMParser().parseFromString(clean(html), "text/html");
const sample = (subject: string) => {
  const html = JAPAN_THREADS.find((t) => t.subject.includes(subject))!.msgs[0]!.html!;
  return new DOMParser().parseFromString(clean(html), "text/html");
};
const filler = "<p>Here is a sentence with several words so that the mail has something to say to its reader today.</p>";

describe("cleanMail", () => {
  it("reads every sample booking without losing anything", () => {
    for (const t of JAPAN_THREADS) {
      const html = t.msgs[0]!.html;
      if (html) expect([t.subject, cleanMail(html).reason]).toEqual([t.subject, null]);
    }
  });

  it("drops the sender's styling, preheader, logo and social icons", () => {
    const d = sample("Kikunoi");
    expect(d.querySelector("[style], [bgcolor], style, font")).toBeNull();
    expect(d.body.textContent).not.toContain("Your table at");
    expect(d.querySelector("img")).toBeNull();
    expect(d.querySelector("h2")?.textContent).toBe("You're booked at Kikunoi Honten");
  });

  it("turns label and value cells into a fact table and the filled link into the main button", () => {
    const d = sample("Kikunoi");
    expect(Array.from(d.querySelectorAll(".fl-facts tr")).map((r) => r.firstElementChild?.textContent)).toEqual(["Date", "Time", "Guests", "Address"]);
    expect(d.querySelector(".fl-primary")?.getAttribute("href")).toBe("https://tablekeep.example/manage");
  });

  it("keeps an address whole when invisible characters are hidden in it", () => {
    expect(clean(`${filler}<p>Signed in as ana.&#8203;&#65279;&#8204;ortiz@mail.&#8203;&#8203;&#8203;example</p>`)).toContain("ana.ortiz@mail.example");
  });

  it("folds legal text away and keeps Unsubscribe in it", () => {
    const foot = sample("Kikunoi").querySelector("details.fl-foot");
    expect(foot?.querySelector("summary")?.textContent).toBe("Unsubscribe and sender details");
    expect(foot?.querySelector('a[href$="/unsubscribe"]')).not.toBeNull();
  });

  it("leaves small print that matters, and a person's own words, in view", () => {
    const main = sample("Floating Lights");
    main.querySelector("details")?.remove();
    expect(main.body.textContent).toContain("Tickets can be changed once");
    expect(dom("<p>Hi Sam,</p><p>Please unsubscribe me from the list.</p>").querySelector("details")).toBeNull();
  });

  it("keeps data tables, old prices and both buttons of a flight confirmation", () => {
    const d = sample("Flight confirmed");
    expect(d.querySelectorAll(".fl-data thead th")).toHaveLength(4);
    expect(d.querySelector("s")?.textContent).toBe("$1,480.00");
    expect(Array.from(d.querySelectorAll(".fl-btn")).map((b) => b.className.includes("fl-primary"))).toEqual([true, false]);
    expect(d.querySelectorAll("li")).toHaveLength(2);
  });

  it("right-aligns amounts and keeps the photo and the QR code", () => {
    expect(sample("ryokan").querySelectorAll("td.fl-num").length).toBeGreaterThan(1);
    expect(sample("ryokan").querySelector("figure img")?.getAttribute("alt")).toContain("Higashiyama");
    expect(sample("Floating Lights").querySelector('img[alt="Entry QR code"]')).not.toBeNull();
  });

  it("keeps the original for picture mail, image maps and charts", () => {
    const pic = '<table width="600"><tr><td><img src="https://x.example/a.jpg" width="600" height="900" alt=""></td></tr><tr><td>Shop the sale</td></tr></table>';
    expect(cleanMail(pic).reason).toBe("picture");
    expect(cleanMail(`${filler}<img src="https://x.example/a.jpg" usemap="#m">`).reason).toBe("image-map");
    const bars = [40, 80, 120, 160, 200].map((w) => `<tr><td width="${w}" height="12" bgcolor="#3366cc"></td></tr>`).join("");
    expect(cleanMail(`<center>${filler}<table>${bars}</table></center>`).reason).toBe("chart");
  });

  it("keeps a photo a person sent and the colors they typed in", () => {
    const d = dom('<div>See below.</div><div><span style="color:#d00000">No, not on Friday.</span></div><img src="cid:photo" width="800">');
    expect(d.querySelector(".fl-red")?.textContent).toBe("No, not on Friday.");
    expect(d.querySelector("figure img")).not.toBeNull();
  });

  it("separates paragraphs but keeps single line breaks", () => {
    const d = dom("<div>Hi Sam,</div><div><br></div><div>First line<br>second line</div><div><br></div><div>Bye</div>");
    expect(Array.from(d.querySelectorAll("p")).map((p) => p.innerHTML)).toEqual(["Hi Sam,", "First line<br>second line", "Bye"]);
  });

  it("hides phone-only copies and keeps desktop ones", () => {
    const css = "<style>.m{display:none}@media (max-width:480px){.m{display:block!important}.d{display:none!important}}</style>";
    const d = dom(`${css}<div class="d">Desktop 10</div><div class="m">Phone 10</div>${filler}`);
    expect(d.body.textContent).toContain("Desktop 10");
    expect(d.body.textContent).not.toContain("Phone");
  });

  it("keeps links that were only an icon, as text", () => {
    const d = dom(`${filler}<a href="https://maps.example/x"><img src="https://x.example/pin.png" width="20" height="20" alt="Map"></a>`);
    expect(d.querySelector('a[href="https://maps.example/x"]')?.textContent).toBe("Map");
  });

  it("survives a malformed link and keeps a barcode at the top and an icon that says something", () => {
    expect(cleanMail(`${filler}<a href="https://"><img src="https://x.example/a.png" width="20" height="20"></a>`).reason).toBeNull();
    expect(dom(`<img src="https://x.example/1.png" alt="Barcode" width="260" height="60">${filler}`).querySelector("figure img")).not.toBeNull();
    expect(dom(`${filler}<p><img src="https://x.example/1.png" alt="Delayed" width="16"> Flight 12</p>`).body.textContent).toContain("Delayed Flight 12");
  });

  it("never folds away a whole short message", () => {
    expect(dom("<p>Please review and open the invoice online today.</p>").querySelector("details")).toBeNull();
  });

  it("escapes text and attributes", () => {
    const html = clean(`<p>1 &lt;script&gt;alert(1)&lt;/script&gt;</p><a href='https://x.example/?a="b'>go</a>`);
    expect(html).not.toContain("<script");
    expect(html).toContain("&quot;b");
    expect(clean(`${filler}<a href="javascript:alert(1)">bad</a>`)).not.toContain("javascript:");
  });

  it("sets right-to-left text by its own direction", () => {
    expect(clean("<p>שלום לכולם</p>")).toContain('dir="auto"');
  });

  it("gives up on absurd nesting instead of crashing, and stays quick on long mail", () => {
    expect(cleanMail(`${"<div>".repeat(400)}deep${"</div>".repeat(400)}`).reason).toBe("too-deep");
    const row = '<tr><td style="padding:8px"><table><tr><td class="k">Item</td><td>12.00</td></tr></table></td></tr>';
    const t = performance.now();
    cleanMail(`<style>.k{color:red}</style><table width="600">${row.repeat(600)}</table>`);
    expect(performance.now() - t).toBeLessThan(3000);
  });
});
