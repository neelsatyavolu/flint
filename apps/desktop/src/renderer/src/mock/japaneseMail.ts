import type { SeedThread } from "./seedTypes";

// An invented payment receipt in Japanese, to try translation on. The mock AI answers from this table, piece by piece.

/** What Penfold sends for each piece, and its translation. */
export const SAMPLE_TRANSLATIONS: Record<string, string> = {
  "お支払いの受領書": "Your payment receipt",
  "Alex Rivera 様": "Dear Alex Rivera,",
  "抹茶堂へのお支払いが完了しました。<1/>この取引が明細に反映されるまで、数日かかる場合があります。": "Your payment to Matchado is complete.<1/>It may take a few days for this transaction to appear on your statement.",
  "取引の詳細": "Transaction details",
  "取引日": "Date",
  "2026年12月28日": "December 28, 2026",
  "お支払い金額": "Amount paid",
  "4,860円": "4,860 yen",
  "お支払い方法": "Payment method",
  "登録済みのカード（末尾 4417）": "Card on file (ending 4417)",
  "<1>取引の詳細を見る</1>": "<1>View transaction details</1>",
  "取引の詳細を見る": "View transaction details",
  "お心当たりのない取引の場合は、<1>ヘルプセンター</1>から<2>60日以内</2>にご連絡ください。": "If you don't recognize this transaction, contact us through the <1>Help Center</1> <2>within 60 days</2>.",
  "このメールは送信専用です。返信はできません。": "This message was sent from an address that can't receive replies.",
};

const html = `<div style="background:#f5f7fa;padding:24px"><table width="560" align="center" style="background:#fff"><tr><td style="padding:28px 32px;font-family:sans-serif">
<h1 style="font-size:24px;color:#003087">お支払いの受領書</h1><p>Alex Rivera 様</p>
<p>抹茶堂へのお支払いが完了しました。<br>この取引が明細に反映されるまで、数日かかる場合があります。</p>
<h2 style="font-size:16px">取引の詳細</h2>
<table width="100%" cellpadding="8" style="border-top:1px solid #ddd"><tr><td>取引日</td><td align="right">2026年12月28日</td></tr><tr><td>お支払い金額</td><td align="right"><b>4,860円</b></td></tr><tr><td>お支払い方法</td><td align="right">登録済みのカード（末尾 4417）</td></tr></table>
<p><a href="https://pay.example/activity" style="display:inline-block;background:#003087;color:#fff;padding:12px 26px;border-radius:22px;text-decoration:none">取引の詳細を見る</a></p>
<p>お心当たりのない取引の場合は、<a href="https://pay.example/help">ヘルプセンター</a>から<b>60日以内</b>にご連絡ください。</p>
<p style="font-size:12px;color:#777">このメールは送信専用です。返信はできません。</p></td></tr></table></div>`;

export const JAPANESE_THREADS: SeedThread[] = [{
  acct: "gmail", subject: "お支払いの受領書", category: "notifications",
  msgs: [{
    from: { name: "Kaede Pay", address: "service@kaedepay.example" }, minsAgo: 190, seen: true, html,
    text: "お支払いの受領書\n\nAlex Rivera 様\n\n抹茶堂へのお支払いが完了しました。この取引が明細に反映されるまで、数日かかる場合があります。\n\n取引日 2026年12月28日\nお支払い金額 4,860円\n\nお心当たりのない取引の場合は、60日以内にご連絡ください。",
  }],
}];
