import { describe, expect, it } from "vitest";
import { detectLanguage } from "./detectLanguage";

const en = "Hi Sam, thanks for sending this over. Can you please confirm that the meeting is still on for Thursday? I will bring the notes from the last call and we can go through them together with the team.";
const es = "Hola Sam, gracias por enviar esto. ¿Puedes confirmar que la reunión sigue en pie para el jueves? Voy a traer las notas de la última llamada y las podemos revisar con el equipo, pero no tengo mucho tiempo.";
const fr = "Bonjour Sam, merci pour votre message. Pouvez-vous confirmer que la réunion est toujours prévue pour jeudi ? Je vais apporter les notes de la dernière réunion et nous pourrons les revoir avec toute l'équipe dans la salle.";
const de = "Hallo Sam, danke für die Nachricht. Kannst du bitte bestätigen, dass das Treffen am Donnerstag noch stattfindet? Ich bringe die Notizen von dem letzten Gespräch mit und wir gehen sie gemeinsam mit dem Team durch.";

// An auto-reply from a hotel in Kyoto: Japanese first, then the same text in English and an English signature.
const bilingual = `お客様各位
この度はお問い合わせ頂きまして、誠にありがとうございます。
コンシェルジュデスクの営業時間は毎日午前9時から午後7時までとなっております。
緊急の際は075-555-0100にご連絡いただきますようお願い申し上げます。
その他お問合せにつきましては、営業時間になりましたらご案内申し上げますので今しばらくお待ちくださいませ。
どうぞよろしくお願い致します。
Dear Guest,
Thank you very much for your message. Our opening hours are from 9am until 7pm in local time. We apologise for the inconveniences caused.
If it is emergency, please call to (+81)75-555-0100. We will respond to you during the opening hours.
Kind regards,
Concierge Team
EXAMPLE KYOTO, Hotels & Resorts, Concierge, Rooms Division
44-1, Example-cho, Kita-ku, Kyoto 603-0000, Japan
concierge@kyoto.example.com www.kyoto.example.com`;

describe("detectLanguage", () => {
  it("finds the Japanese in a bilingual message, with confidence", () => {
    expect(detectLanguage(bilingual)).toEqual({ name: "Japanese", confident: true });
  });
  it("is confident about clear text in one language", () => {
    for (const text of [en, es, fr, de]) expect(detectLanguage(text)?.confident).toBe(true);
  });
  it("tells Chinese from Japanese", () => {
    expect(detectLanguage("您好，感谢您的来信。我们已经收到您的预订申请，会尽快与您联系确认。")?.name).toBe("Chinese");
  });
  it("is not confident when another script only makes up a smaller part of the message", () => {
    const mixed = "Hi Sam, the room is booked for Thursday, see you there. Please bring the signed form and your passport.\n株式会社サンプル 営業部 田中太郎 東京都千代田区";
    expect(detectLanguage(mixed)).toEqual({ name: "Japanese", confident: false });
  });
  it("is not confident when few words of the language are recognised", () => {
    const sparse = "Reunión equipo jueves: revisar presupuesto anual, contratos proveedores, calendario entregas para clientes, propuesta diseño, muy importante confirmar asistencia, también enviar documentos pendientes antes viernes";
    expect(detectLanguage(sparse)).toEqual({ name: "Spanish", confident: false });
  });
  it("recognises common Latin-script languages", () => {
    expect(detectLanguage(en)?.name).toBe("English");
    expect(detectLanguage(es)?.name).toBe("Spanish");
    expect(detectLanguage(fr)?.name).toBe("French");
    expect(detectLanguage(de)?.name).toBe("German");
  });
  it("recognises other scripts", () => {
    expect(detectLanguage("こんにちは、会議は木曜日で大丈夫ですか。ノートを持っていきます。よろしくお願いします。")?.name).toBe("Japanese");
    expect(detectLanguage("नमस्ते सैम, क्या गुरुवार की बैठक अभी भी तय है? मैं नोट्स लेकर आऊंगा।")?.name).toBe("Hindi");
  });
  it("is silent on short or unclear text", () => {
    expect(detectLanguage("ok thanks")).toBeNull();
    expect(detectLanguage("")).toBeNull();
    expect(detectLanguage("Invoice 2291 Quillworks Ltd 3 Oct 2026 PO 88213 total 1,240.00 USD net 30 terms apply to all open balances listed")).toBeNull();
  });
});
