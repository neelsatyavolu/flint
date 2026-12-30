import Foundation

/// The second look at a mail the exact phrasings in `CodeDetector` found nothing in. Port of
/// `packages/core/src/codes/score.ts`, which explains the evidence and the patterns; keep both in step.
enum CodeScore {
    private static let codeWord = JSRegex(literal: ##"\b(?:otp|pin|tan|passcode|token|clave|contraseña temporal|(?:one[- ]?time|temporary|single[- ]use)[ -]?(?:password|pass|pin)|verification number)\b|[a-z]*(?:code|kod|kode|kodu|kodunuz|kody|koden|codice|codigo|código)\b|m[ãa] (?:xác|otp|đăng|của)|(?:^|[^а-яё])код(?:а|ом)?(?![а-яё])|コード|認証番号|確認番号|認証キー|ワンタイムパスワード|暗証番号|验证码|驗證碼|校验码|校驗碼|动态码|動態碼|認證碼|安全码|인증 ?번호|인증 ?코드|코드|رمز|קוד|कोड|ओटीपी"##, ignoreCase: true)
    private static let otherCode = JSRegex(literal: ##"\b(?:zip|post|postal|area|country|source|error|status|response|qr|bar|promo|promotional|promotion|coupon|discount|voucher|gift|dress|swift|sort|tax|product|item|model|campaign|referral|invite|invitation|tracking|booking|reservation|rate|building|door|gate|entry|airport|backup|recovery|claude|vs|visual studio|morse|color|colour)[- ]?codes?\b|\bcode (?:of conduct|review|path|base|editor|workshop|sample|snippet|is cleaner)|\bcodebase\b"##, ignoreCase: true)
    private static let signIn = JSRegex(literal: ##"\b(?:sign(?:ed|ing|s)?[- ]?(?:in|up|on)|log(?:ged|ging|s)?[- ]?(?:in|on)|verif|authenti|authori[sz]|two[- ]?(?:factor|step)|2fa|mfa|one[- ]?time|otp|passcode|password|identity|security code|access code|confirm|activat|new device|don't share|do not share)|engangs|eenmalig|einmal|usage unique|solo uso|uso único|jednoraz|tek kullan|inici(?:a|ar|o|e) (?:de )?sesi[óo]n|contraseña|acceso|verificaci|v[ée]rifi|connexion|connecter|mot de passe|anmeld|einlogg|best[äa]tig|sicherheits|passwort|entrar na|senha|acesso|verifica|accesso|accedi|inlogg|wachtwoord|geldig|logowani|zalog|weryfik|has[łl]o|giri[şs]|do[ğg]rula|[şs]ifre|logga in|bekr[äa]ft|bekr[æe]ft|innlogg|вход|войти|войд|подтвержд|парол|ログイン|サインイン|認証|本人確認|登录|登入|登錄|验证|驗證|認證|로그인|인증|đăng nhập|xác minh|xác thực|\bmasuk\b|تسجيل الدخول|تحقق|אימות|כניסה|लॉगिन|सत्याप"##, ignoreCase: true)
    private static let expires = JSRegex(literal: ##"(?:expir|valid|good for|works? for|work for|active for|abl[äa]uf|g[üu]ltig|v[áa]lid|caduc|vence|scad|verloopt|geldig|ważn|geçerli|g[äa]ller|gælder|gjelder|действ|有効|有效|유효|hiệu lực|berlaku)[^\n]{0,60}\d{1,3}[ -]?(?:min|hour|hr|heure|hora|stund|or[ae]|uur|uren|godz|saat|dakika|tim|час|мин|分|時間|小时|小時|分钟|분|시간|phút)|\d{1,3} ?(?:min[a-zéíù]*|分钟|分鐘|分|분)[^\n]{0,20}(?:gültig|geldig|valid|内|以内|안에|gälde|geçerli)"##, ignoreCase: true)
    private static let secret = JSRegex(literal: ##"(?:do not|don['’]t|never|not to|please don['’]t)[^.\n]{0,20}(?:share|forward|give|tell)|no (?:lo |la )?compart|ne (?:le |la )?(?:partagez|communiquez)|não (?:o )?(?:compartilhe|partilhe)|non (?:condivid|comunic)|nicht (?:weiter|teilen|mit)|никому|勿泄露|勿洩漏|勿告知|教えないで|공유하지"##, ignoreCase: true)
    private static let notAsked = JSRegex(literal: ##"(?:didn['’]t|did not|haven['’]t|have not|weren['’]t|wasn['’]t)[^.\n]{0,20}(?:request|ask|make|try|attempt|you|sign|log|initiate)|si no (?:solicit|has|fuiste|lo)|si vous n|falls sie (?:das |dies )?nicht|wenn sie (?:das |dies )?nicht|se (?:você|voce) não|se non (?:hai|sei)|心当たり|本人操作|요청하지"##, ignoreCase: true)
    private static let otherNumber = JSRegex(literal: ##"\b(?:order|booking|reservation|itinerary|receipt|invoice|tracking|flight|ticket|promo|coupon|discount|gift|package|parcel|locker|pick[- ]?up|delivery|shipment|shipped|merged|commit|pull request|pr|issue|document|suite|floor|street|avenue|blvd|p\.?o\.? box|copyright|webinar|meeting|(?:case|account|reference|ref|request|customer|member|policy|serial|card|confirmation) ?(?:number|no\b|#|id)|ending (?:in|with)|last (?:four|4)|for account|call|tel|fax|phone number|extension|questions|zip)\b|[©#$€£¥₹]"##, ignoreCase: true)
    private static let reports = JSRegex(literal: ##"\b(?:settings?(?! up| page)|enabled|disabled|updated|changed|turned o[nf]f?|compromised|may be|might be|has been|have been|was used|were|used one|suspicious|expired)\b"##, ignoreCase: true)
    private static let join = JSRegex(literal: ##"(?:[:：=]|\b(?:is|are|es|est|ist|lautet|jest|er|av|to)|(?:^|\s)(?:è|é|är|là|это)|[はは为為是]|는|은)[\s"'“”*(\[]*\z"##, ignoreCase: true)
    private static let joinAfter = JSRegex(literal: ##"^[\s"'“”*)\]]*(?:is|as|ist|es|est|jest|är|er|é|è|-|–|—)\s"##, ignoreCase: true)
    private static let verb = JSRegex(literal: ##"\b(?:enter|use|type|input|submit|provide|paste|copy|introdu(?:ce|zca|cir)|ingres[ae]|utili[cz][ae]|us[ae]|saisi(?:ssez|r)|utilise[zr]|entrez|insira|digite|gib|geben|verwende[n]?|inserisci|voer|gebruik|wpisz|użyj|girin|ange|введите)\b|入力|输入|輸入|입력|nhập"##, ignoreCase: true)
    private static let verbDirect = JSRegex(literal: ##"\b(?:enter|use|type|input|submit|introduce|ingresa|utiliza|saisissez|utilisez|entrez|insira|digite|inserisci|verwenden sie|geben sie|voer)\s+["'“”*(\[]*\z"##, ignoreCase: true)
    private static let unitAfter = JSRegex(literal: ##"^\s*(?:min(?:ute)?s?|hours?|days?|people|persons|users?|points?|miles|items?|members|times|employees|customers|lines?|accounts?|companies|km|kb|mb|gb|am|pm|usd|eur|%)\b"##, ignoreCase: true)
    private static let monthBefore = JSRegex(literal: ##"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,? (?:\d{1,2}(?:st|nd|rd|th)?,? )?\z"##, ignoreCase: true)
    private static let stateBefore = JSRegex(literal: ##"(?:^|[\s,])[A-Z]{2}\.? \z"##)
    private static let candidate = JSRegex(literal: ##"(?<![A-Za-z0-9_@.+\-/=?&$#€£])(\d{4}[ -]\d{4}|\d{3}[ -]\d{3}|\d(?:[ -]\d){3,7}|\d{2}(?: \d{2}){2,3}|\d{4,8}|[A-Za-z0-9]{3,4}-[A-Za-z0-9]{3,4}|[A-Za-z0-9]{5,8})(?![A-Za-z0-9_@\-/%=]|[ -]\d|[.,:]\d|\.[a-z])"##)
    private static let payment = JSRegex(literal: ##"\b(?:invoice|receipt|card ending|payment (?:of|received|date|method)|amount (?:paid|due|charged)|total (?:paid|charged))\b"##, ignoreCase: true)

    private static let needed = 5
    private static let neededForYear = 9
    private static let maxChars = 24_000
    private static let maxLines = 400
    private static let reach = 160

    private static let allDigits = JSRegex(literal: #"^\d+\z"#)
    private static let mixed = JSRegex(literal: #"\d.*[A-Za-z]|[A-Za-z].*\d"#)
    private static let endsInWord = JSRegex(literal: #"^\d+[a-z]+\z|^[A-Za-z][a-z]+\d+\z"#)
    private static let innerCapitals = JSRegex(literal: "[a-z][A-Z][a-z]*[A-Z]|[a-z][A-Z]{2}")
    private static let year = JSRegex(literal: #"^(?:19|20)\d\d\z"#)
    private static let endsWithColon = JSRegex(literal: #"[:：]\s*\z"#)
    private static let sentenceEnd = JSRegex(literal: #"[.!?](?:\s|\z)|[。！？]"#)
    private static let sentenceBreak = JSRegex(literal: #"[.!?]\s|[。！？]"#)

    private enum Shape { case digits, letters }

    private static func bare(_ token: String) -> String { token.filter { $0 != " " && $0 != "-" } }

    private static func shape(of token: String) -> Shape? {
        let b = bare(token)
        if allDigits.test(b) { return (4...8).contains(b.count) ? .digits : nil }
        if mixed.test(b) { return endsInWord.test(b) ? nil : .letters }
        // Letters alone are a code only when no word looks like it: hardly any vowels, or capitals inside.
        if b.count < 6 { return nil }
        if b == b.uppercased() { return b.filter { "AEIOUY".contains($0) }.count * 6 <= b.count ? .letters : nil }
        return innerCapitals.test(b) ? .letters : nil
    }

    private static func lastSentence(_ s: String) -> String {
        let tail = String(s.suffix(reach)) as NSString
        guard let end = sentenceBreak.all(in: tail as String).last?.result.range else { return tail as String }
        return tail.substring(from: end.location + end.length)
    }

    private static func firstSentence(_ s: String) -> String {
        let head = String(s.prefix(reach)) as NSString
        guard let end = sentenceEnd.first(in: head as String)?.result.range else { return head as String }
        return head.substring(to: end.location)
    }

    private static func names(_ s: String) -> Bool { codeWord.test(s) && !otherCode.test(s) }

    /// A receipt: its "authorization code" is the bank's, not one to enter.
    static func isPaymentMail(_ body: String) -> Bool { payment.test(body) }

    /// The paragraph above a line (its three nearest lines), or below it.
    private static func paragraph(_ lines: [String], _ from: Int, _ step: Int) -> String {
        var i = from + step
        while lines.indices.contains(i), abs(i - from) <= 4, lines[i].isEmpty { i += step }
        var out: [String] = []
        while lines.indices.contains(i), !lines[i].isEmpty, out.count < 3 { out.append(lines[i]); i += step }
        return String((step == 1 ? out : out.reversed()).joined(separator: " ").suffix(reach * 2))
    }

    /// The likeliest code in a mail, or nil. `lines` are trimmed, with single spaces.
    static func best(subject: String, lines: [String]) -> String? {
        let body = lines.joined(separator: "\n")
        let length = body.utf16.count
        if length > maxChars || lines.count > maxLines * 4 { return nil }
        if length > 6000 && !signIn.test(subject) && !names(subject) { return nil }
        if isPaymentMail(body) { return nil }
        let all = subject + "\n" + body
        guard signIn.test(all) else { return nil }
        let handedOver = expires.test(body) || secret.test(body) || notAsked.test(body)
        let subjectScore = names(subject) ? 2 : signIn.test(subject) ? 1 : 0

        var best: (token: String, score: Int)?
        for (i, line) in lines.prefix(maxLines).enumerated() where !line.isEmpty && line.utf16.count <= 1000 {
            for m in candidate.all(in: line) {
                guard let token = m[1], let shape = shape(of: token) else { continue }
                let range = m.result.range(at: 1)
                let pre = (line as NSString).substring(to: range.location)
                let post = (line as NSString).substring(from: range.location + range.length)
                guard let score = score(token, shape, pre, post, lines, i, handedOver: handedOver, all: all) else { continue }
                let total = score + subjectScore
                if total < (year.test(token) ? neededForYear : needed) { continue }
                if best == nil || total > best!.score { best = (shape == .digits ? bare(token) : token, total) }
            }
        }
        return best?.token
    }

    /// The evidence around one number, without the subject's; nil when it is something else.
    private static func score(_ token: String, _ shape: Shape, _ pre: String, _ post: String, _ lines: [String], _ i: Int, handedOver: Bool, all: String) -> Int? {
        let before = lastSentence(pre)
        let after = firstSentence(post)
        let alone = !(pre + post).contains { $0.isLetter || $0.isNumber }
        let above = alone ? paragraph(lines, i, -1) : ""
        let near = alone ? above : before + " " + after
        if otherNumber.test(near) || otherCode.test(near) || unitAfter.test(post) || monthBefore.test(pre) || stateBefore.test(pre) || stateBefore.test(above + " ") { return nil }
        if reports.test(near) { return nil }

        var score = handedOver ? 2 : 0
        var named = false
        if alone {
            let below = paragraph(lines, i, 1)
            score += 2
            if names(above) { score += 3; named = true }
            else if names(below) && !otherNumber.test(firstSentence(below)) { score += 2; named = true }
            else if signIn.test(above) && handedOver { score += 1; named = names(all) }
            if verb.test(above) || verb.test(below) { score += 1 }
        } else {
            let colon = endsWithColon.test(pre)
            if names(before) { score += 3; named = true }
            else if names(after) { score += joinAfter.test(post) ? 3 : 2; named = true }
            if join.test(pre) { score += 1 }
            if verbDirect.test(pre) { score += 3; named = named || signIn.test(after) || handedOver }
            else if verb.test(before) {
                score += 1
                named = named || (colon && signIn.test(before))
                if colon && !names(before) { score += 1 }
            }
            if signIn.test(before + " " + after) { score += 1 }
        }
        // Nothing calls it a code: it is just a number in the mail.
        guard named else { return nil }
        if shape == .digits && bare(token).count == 6 { score += 1 }
        // Letters are words more often than codes, so they need a line of their own or a word that leads straight in.
        if shape == .letters && !alone && !join.test(pre) { return nil }
        return score
    }
}
