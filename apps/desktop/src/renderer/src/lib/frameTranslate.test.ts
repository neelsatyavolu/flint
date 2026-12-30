import { describe, expect, it } from "vitest";
import { translateFrame, type WantPart } from "./frameTranslate";

/** Answers later, from `answers`; `null` fails. */
function translator(answers: Record<string, string | null>) {
  const asked: string[] = [];
  const open: (() => void)[] = [];
  const want: WantPart = (part, reply) => {
    asked.push(part);
    open.push(() => { if (part in answers) reply(answers[part]!); });
    return () => undefined;
  };
  return { asked, want, land: () => open.splice(0).forEach((f) => f()), answers };
}
const page = (html: string) => {
  document.body.innerHTML = html;
  return document;
};

describe("translateFrame", () => {
  it("replaces the words and keeps the layout, links and pictures", () => {
    const doc = page('<table><tr><td>Hola</td><td align="right"><b>4 euros</b></td></tr></table><p>Lee <a href="https://x.example">la guía</a> hoy <img src="a.png"></p>');
    const t = translator({ "Hola": "Hello", "4 euros": "4 euros!", "Lee <1>la guía</1> hoy <2/>": "Read <1>the guide</1> today <2/>" });
    translateFrame(doc, t.want, true);
    expect(t.asked).toEqual(["Hola", "4 euros", "Lee <1>la guía</1> hoy <2/>"]);
    t.land();
    expect(doc.body.innerHTML).toBe('<table><tbody><tr><td>Hello</td><td align="right"><b>4 euros!</b></td></tr></tbody></table><p>Read <a href="https://x.example">the guide</a> today <img src="a.png"></p>');
  });

  it("switches between the original and the translation, and puts the original back when it stops", () => {
    const html = "<p>Hola <b>Ana</b></p>";
    const doc = page(html);
    const t = translator({ "Hola <1>Ana</1>": "Hello <1>Ana</1>" });
    const f = translateFrame(doc, t.want, true);
    t.land();
    expect(doc.body.textContent).toBe("Hello Ana");
    f.setShown(false);
    expect(doc.body.innerHTML).toBe(html);
    f.setShown(true);
    expect(doc.body.textContent).toBe("Hello Ana");
    f.stop();
    expect(doc.body.innerHTML).toBe(html);
  });

  it("leaves a piece alone when its markers come back wrong", () => {
    for (const bad of ["Hello Ana", "Hello <1>Ana", "<1>Hello</1> <1>Ana</1>", "Hello <1/>", "Hello <2>Ana</2><1>x</1>"]) {
      const doc = page("<p>Hola <b>Ana</b></p>");
      const t = translator({ "Hola <1>Ana</1>": bad });
      translateFrame(doc, t.want, true);
      t.land();
      expect(doc.body.innerHTML).toBe("<p>Hola <b>Ana</b></p>");
    }
  });

  it("never turns an answer into markup", () => {
    const doc = page("<p>Hola</p>");
    const t = translator({ Hola: '<img src=x onerror="alert(1)">' });
    translateFrame(doc, t.want, true);
    t.land();
    expect(doc.querySelector("img")).toBeNull();
  });

  it("asks again for what failed, and only for that", () => {
    const doc = page("<p>Uno</p><p>Dos</p>");
    const t = translator({ Uno: "One", Dos: null });
    const f = translateFrame(doc, t.want, true);
    t.land();
    t.asked.length = 0;
    t.answers["Dos"] = "Two";
    f.retry();
    t.land();
    expect(t.asked).toEqual(["Dos"]);
    expect(doc.body.textContent).toBe("OneTwo");
  });

  it("splits at double line breaks, and skips hidden text, numbers and lines not in the foreign script", () => {
    page('<div>お支払いが完了しました<br><br>ご連絡ください</div><div style="display:none">隠し</div><p>4,860</p><p>PayPal Inc.</p>');
    const t = translator({});
    translateFrame(document, t.want, true);
    expect(t.asked).toEqual(["お支払いが完了しました", "ご連絡ください"]);
  });
});
