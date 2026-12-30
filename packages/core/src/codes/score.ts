/**
 * The second look at a mail the exact phrasings in detect.ts found nothing in. Every number that could be a code is weighed
 * by what stands around it: a word for "code" (in the languages mail comes in), a line of its own, an instruction to enter
 * it, a mention that it expires or must not be shared. It counts only in mail about signing in or confirming something, and
 * never when its sentence is about an order, a phone number, an address or anything else that is numbered.
 *
 * Kept free of lookups and dates, and in step with CodeScore.swift.
 */

/** Words that mean the code itself. Letters may come before "code", as in Sicherheitscode. */
const CODE_WORD = /\b(?:otp|pin|tan|passcode|token|clave|contraseña temporal|(?:one[- ]?time|temporary|single[- ]use)[ -]?(?:password|pass|pin)|verification number)\b|[a-z]*(?:code|kod|kode|kodu|kodunuz|kody|koden|codice|codigo|código)\b|m[ãa] (?:xác|otp|đăng|của)|(?:^|[^а-яё])код(?:а|ом)?(?![а-яё])|コード|認証番号|確認番号|認証キー|ワンタイムパスワード|暗証番号|验证码|驗證碼|校验码|校驗碼|动态码|動態碼|認證碼|安全码|인증 ?번호|인증 ?코드|코드|رمز|קוד|कोड|ओटीपी/i;
/** Codes that are not for signing in. */
const OTHER_CODE = /\b(?:zip|post|postal|area|country|source|error|status|response|qr|bar|promo|promotional|promotion|coupon|discount|voucher|gift|dress|swift|sort|tax|product|item|model|campaign|referral|invite|invitation|tracking|booking|reservation|rate|building|door|gate|entry|airport|backup|recovery|claude|vs|visual studio|morse|color|colour)[- ]?codes?\b|\bcode (?:of conduct|review|path|base|editor|workshop|sample|snippet|is cleaner)|\bcodebase\b/i;

/** The mail is about getting into an account or proving something. */
const SIGN_IN = /\b(?:sign(?:ed|ing|s)?[- ]?(?:in|up|on)|log(?:ged|ging|s)?[- ]?(?:in|on)|verif|authenti|authori[sz]|two[- ]?(?:factor|step)|2fa|mfa|one[- ]?time|otp|passcode|password|identity|security code|access code|confirm|activat|new device|don't share|do not share)|engangs|eenmalig|einmal|usage unique|solo uso|uso único|jednoraz|tek kullan|inici(?:a|ar|o|e) (?:de )?sesi[óo]n|contraseña|acceso|verificaci|v[ée]rifi|connexion|connecter|mot de passe|anmeld|einlogg|best[äa]tig|sicherheits|passwort|entrar na|senha|acesso|verifica|accesso|accedi|inlogg|wachtwoord|geldig|logowani|zalog|weryfik|has[łl]o|giri[şs]|do[ğg]rula|[şs]ifre|logga in|bekr[äa]ft|bekr[æe]ft|innlogg|вход|войти|войд|подтвержд|парол|ログイン|サインイン|認証|本人確認|登录|登入|登錄|验证|驗證|認證|로그인|인증|đăng nhập|xác minh|xác thực|\bmasuk\b|تسجيل الدخول|تحقق|אימות|כניסה|लॉगिन|सत्याप/i;

/** Said of codes: they run out, are secret, or were asked for by somebody. */
const EXPIRES = /(?:expir|valid|good for|works? for|work for|active for|abl[äa]uf|g[üu]ltig|v[áa]lid|caduc|vence|scad|verloopt|geldig|ważn|geçerli|g[äa]ller|gælder|gjelder|действ|有効|有效|유효|hiệu lực|berlaku)[^\n]{0,60}\d{1,3}[ -]?(?:min|hour|hr|heure|hora|stund|or[ae]|uur|uren|godz|saat|dakika|tim|час|мин|分|時間|小时|小時|分钟|분|시간|phút)|\d{1,3} ?(?:min[a-zéíù]*|分钟|分鐘|分|분)[^\n]{0,20}(?:gültig|geldig|valid|内|以内|안에|gälde|geçerli)/i;
const SECRET = /(?:do not|don['’]t|never|not to|please don['’]t)[^.\n]{0,20}(?:share|forward|give|tell)|no (?:lo |la )?compart|ne (?:le |la )?(?:partagez|communiquez)|não (?:o )?(?:compartilhe|partilhe)|non (?:condivid|comunic)|nicht (?:weiter|teilen|mit)|никому|勿泄露|勿洩漏|勿告知|教えないで|공유하지/i;
const NOT_ASKED = /(?:didn['’]t|did not|haven['’]t|have not|weren['’]t|wasn['’]t)[^.\n]{0,20}(?:request|ask|make|try|attempt|you|sign|log|initiate)|si no (?:solicit|has|fuiste|lo)|si vous n|falls sie (?:das |dies )?nicht|wenn sie (?:das |dies )?nicht|se (?:você|voce) não|se non (?:hai|sei)|心当たり|本人操作|요청하지/i;

/** Numbered things that are not codes, in the sentence of the number or in the paragraph above it. */
const OTHER_NUMBER = /\b(?:order|booking|reservation|itinerary|receipt|invoice|tracking|flight|ticket|promo|coupon|discount|gift|package|parcel|locker|pick[- ]?up|delivery|shipment|shipped|merged|commit|pull request|pr|issue|document|suite|floor|street|avenue|blvd|p\.?o\.? box|copyright|webinar|meeting|(?:case|account|reference|ref|request|customer|member|policy|serial|card|confirmation) ?(?:number|no\b|#|id)|ending (?:in|with)|last (?:four|4)|for account|call|tel|fax|phone number|extension|questions|zip)\b|[©#$€£¥₹]/i;
/** The sentence reports on a code instead of handing one over. */
const REPORTS = /\b(?:settings?(?! up| page)|enabled|disabled|updated|changed|turned o[nf]f?|compromised|may be|might be|has been|have been|was used|were|used one|suspicious|expired)\b/i;

/** Leads straight into the code: "is", a colon, or the like. */
const JOIN = /(?:[:：=]|\b(?:is|are|es|est|ist|lautet|jest|er|av|to)|(?:^|\s)(?:è|é|är|là|это)|[はは为為是]|는|은)[\s"'“”*(\[]*$/i;
/** Follows the code: "is your ...", "ist Ihr ...". */
const JOIN_AFTER = /^[\s"'“”*)\]]*(?:is|as|ist|es|est|jest|är|er|é|è|-|–|—)\s/i;
const VERB = /\b(?:enter|use|type|input|submit|provide|paste|copy|introdu(?:ce|zca|cir)|ingres[ae]|utili[cz][ae]|us[ae]|saisi(?:ssez|r)|utilise[zr]|entrez|insira|digite|gib|geben|verwende[n]?|inserisci|voer|gebruik|wpisz|użyj|girin|ange|введите)\b|入力|输入|輸入|입력|nhập/i;
/** "Enter 482913 to ...": the number is the object of the verb. */
const VERB_DIRECT = /\b(?:enter|use|type|input|submit|introduce|ingresa|utiliza|saisissez|utilisez|entrez|insira|digite|inserisci|verwenden sie|geben sie|voer)\s+["'“”*(\[]*$/i;

const UNIT_AFTER = /^\s*(?:min(?:ute)?s?|hours?|days?|people|persons|users?|points?|miles|items?|members|times|employees|customers|lines?|accounts?|companies|km|kb|mb|gb|am|pm|usd|eur|%)\b/i;
const MONTH_BEFORE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,? (?:\d{1,2}(?:st|nd|rd|th)?,? )?$/i;
/** "CA 94304" and "code 94304" in an address: a state, then a ZIP code. Case matters. */
const STATE_BEFORE = /(?:^|[\s,])[A-Z]{2}\.? $/;

const DIGITS = String.raw`\d{4}[ -]\d{4}|\d{3}[ -]\d{3}|\d(?:[ -]\d){3,7}|\d{2}(?: \d{2}){2,3}|\d{4,8}`;
const LETTERS = String.raw`[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[A-Za-z0-9]{5,8}`;
/** Letters of other scripts may touch the code ("验证码是204518，"), Latin ones may not. */
const CANDIDATE = new RegExp(String.raw`(?<![A-Za-z0-9_@.+\-/=?&$#€£])(${DIGITS}|${LETTERS})(?![A-Za-z0-9_@\-/%=]|[ -]\d|[.,:]\d|\.[a-z])`, "g");

const NEEDED = 5;
const NEEDED_FOR_YEAR = 9;
const MAX_CHARS = 24_000;
const MAX_LINES = 400;
const REACH = 160;

type Shape = "digits" | "letters";

function shapeOf(token: string): Shape | null {
  const bare = token.replace(/[ -]/g, "");
  if (/^\d+$/.test(bare)) return bare.length >= 4 && bare.length <= 8 ? "digits" : null;
  if (/\d/.test(bare) && /[A-Za-z]/.test(bare)) {
    // "1st", "10am" and "30days" are too short or end in a word; a code mixes, or is all capitals.
    if (/^\d+[a-z]+$/.test(bare) || /^[A-Za-z][a-z]+\d+$/.test(bare)) return null;
    return "letters";
  }
  // Letters alone are a code only when no word looks like it: hardly any vowels, or capitals inside.
  if (bare.length < 6) return null;
  if (bare === bare.toUpperCase()) return (bare.match(/[AEIOUY]/g)?.length ?? 0) <= bare.length / 6 ? "letters" : null;
  return /[a-z][A-Z][a-z]*[A-Z]|[a-z][A-Z]{2}/.test(bare) ? "letters" : null;
}

const lastSentence = (s: string): string => s.slice(-REACH).split(/[.!?]\s|[。！？]/).pop() ?? "";
const firstSentence = (s: string): string => s.slice(0, REACH).split(/[.!?](?:\s|$)|[。！？]/)[0] ?? "";
const names = (s: string): boolean => CODE_WORD.test(s) && !OTHER_CODE.test(s);

/** The paragraph above a line (its three nearest lines), or below it. */
function paragraph(lines: readonly string[], from: number, step: 1 | -1): string {
  let i = from + step;
  while (i >= 0 && i < lines.length && Math.abs(i - from) <= 4 && lines[i] === "") i += step;
  const out: string[] = [];
  for (; i >= 0 && i < lines.length && lines[i] !== "" && out.length < 3; i += step) out.push(lines[i]!);
  return (step === 1 ? out : out.reverse()).join(" ").slice(-REACH * 2);
}

/** A receipt: its "authorization code" is the bank's, not one to enter. */
export const isPaymentMail = (body: string): boolean => /\b(?:invoice|receipt|card ending|payment (?:of|received|date|method)|amount (?:paid|due|charged)|total (?:paid|charged))\b/i.test(body);

/** The likeliest code in a mail, or null. `lines` are trimmed, with single spaces. */
export function scoreCodes(subject: string, lines: readonly string[]): string | null {
  const body = lines.join("\n");
  if (body.length > MAX_CHARS || lines.length > MAX_LINES * 4) return null;
  if (body.length > 6000 && !SIGN_IN.test(subject) && !names(subject)) return null;
  if (isPaymentMail(body)) return null;
  const all = `${subject}\n${body}`;
  if (!SIGN_IN.test(all)) return null;
  const handedOver = EXPIRES.test(body) || SECRET.test(body) || NOT_ASKED.test(body);
  const subjectScore = names(subject) ? 2 : SIGN_IN.test(subject) ? 1 : 0;

  let best: { token: string; score: number } | null = null;
  lines.slice(0, MAX_LINES).forEach((line, i) => {
    if (!line || line.length > 1000) return;
    for (const m of line.matchAll(CANDIDATE)) {
      const token = m[1]!;
      const shape = shapeOf(token);
      if (!shape) continue;
      const pre = line.slice(0, m.index);
      const post = line.slice(m.index + token.length);
      const before = lastSentence(pre);
      const after = firstSentence(post);
      const alone = !/[\p{L}\p{N}]/u.test(pre + post);
      const above = alone ? paragraph(lines, i, -1) : "";
      const near = alone ? above : `${before} ${after}`;
      if (OTHER_NUMBER.test(near) || OTHER_CODE.test(near) || UNIT_AFTER.test(post) || MONTH_BEFORE.test(pre) || STATE_BEFORE.test(pre) || STATE_BEFORE.test(`${above} `)) continue;
      if (REPORTS.test(near)) continue;

      let score = subjectScore + (handedOver ? 2 : 0);
      let named = false;
      if (alone) {
        const below = paragraph(lines, i, 1);
        score += 2;
        if (names(above)) { score += 3; named = true; }
        else if (names(below) && !OTHER_NUMBER.test(firstSentence(below))) { score += 2; named = true; }
        else if (SIGN_IN.test(above) && handedOver) { score += 1; named = names(all); }
        if (VERB.test(above) || VERB.test(below)) score += 1;
      } else {
        if (names(before)) { score += 3; named = true; }
        else if (names(after)) { score += JOIN_AFTER.test(post) ? 3 : 2; named = true; }
        if (JOIN.test(pre)) score += 1;
        if (VERB_DIRECT.test(pre)) { score += 3; named ||= SIGN_IN.test(after) || handedOver; }
        else if (VERB.test(before)) { score += 1; named ||= /[:：]\s*$/.test(pre) && SIGN_IN.test(before); if (!names(before) && /[:：]\s*$/.test(pre)) score += 1; }
        if (SIGN_IN.test(`${before} ${after}`)) score += 1;
      }
      // Nothing calls it a code: it is just a number in the mail.
      if (!named) continue;
      const digits = token.replace(/[ -]/g, "");
      if (shape === "digits" && digits.length === 6) score += 1;
      // Letters are words more often than codes, so they need a line of their own or a word that leads straight in.
      if (shape === "letters" && !alone && !JOIN.test(pre)) continue;
      if (score < (/^(?:19|20)\d\d$/.test(token) ? NEEDED_FOR_YEAR : NEEDED)) continue;
      if (!best || score > best.score) best = { token: shape === "digits" ? digits : token, score };
    }
  });
  return (best as { token: string } | null)?.token ?? null;
}
