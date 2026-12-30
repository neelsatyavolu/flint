import { svgUri } from "./bodies";
import { DAY, type SeedThread } from "./seedTypes";

// Invented bookings for one trip, marked up the ways real booking mail is: nested tables, class rules, bulletproof
// buttons, spacer images, hidden preheaders. They fill the demo project and exercise clean view.

const photo = (a: string, b: string, c: string) => svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1200" height="600" fill="url(#s)"/><circle cx="880" cy="190" r="70" fill="#fff" opacity=".75"/><path d="M0 430 L260 250 L430 370 L640 190 L900 400 L1200 270 V600 H0Z" fill="${c}" opacity=".55"/><path d="M0 500 L300 390 L620 500 L900 420 L1200 510 V600 H0Z" fill="${c}"/></svg>`);
const LOGO = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="140" height="40"><rect width="140" height="40" fill="#b3261e"/></svg>`);
const ICON = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="12" fill="#3b5998"/></svg>`);
const QR = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 9 9"><rect width="9" height="9" fill="#fff"/><path d="M1 1h3v3H1zM5 1h1v1H5zM6 3h2v1H6zM1 5h1v2H1zM3 5h2v1H3zM5 6h1v2H5zM7 5h1v1H7zM3 7h1v1H3zM7 7h1v1H7z" fill="#000"/></svg>`);
const SPACER = '<img src="https://img.example.com/spacer.gif" width="1" height="24" alt="">';
const preheader = (t: string) => `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${t}&nbsp;&zwnj;&nbsp;&zwnj;</div>`;
const social = `<tr><td align="center"><a href="https://facebook.example/x"><img src="${ICON}" width="24" height="24" alt="Facebook"></a> <a href="https://instagram.example/x"><img src="${ICON}" width="24" height="24" alt="Instagram"></a></td></tr>`;

/** Restaurant booking: facts in a two-column table, a VML-style button in its own table, class rules for the look. */
const tableHtml = (o: { place: string; city: string; address: string; date: string; time: string; party: string; note: string }) => `<style>.wrap{background:#f6f1e7}.big{font-size:26px;font-weight:700;color:#7a1f1f}.k{color:#998;font-size:12px;text-transform:uppercase}.v{font-size:15px;color:#222}@media only screen and (max-width:480px){.k{display:none}}</style>
${preheader(`Your table at ${o.place} is confirmed`)}
<table width="100%" class="wrap"><tr><td align="center"><table width="600" bgcolor="#ffffff" cellpadding="0" cellspacing="0">
<tr><td style="padding:24px" align="center"><img src="${LOGO}" width="140" height="40" alt="TableKeep logo"></td></tr>
<tr><td style="padding:0 32px" class="big">You're booked at ${o.place}</td></tr>
<tr><td style="padding:8px 32px;color:#444;font-size:15px">Hi Alex, your reservation is confirmed. We look forward to welcoming you.</td></tr>
<tr><td style="padding:16px 32px"><table width="100%" cellpadding="8" style="border:1px solid #e5dfd2">
<tr><td class="k">Date</td><td class="v">${o.date}</td></tr><tr><td class="k">Time</td><td class="v">${o.time}</td></tr><tr><td class="k">Guests</td><td class="v">${o.party}</td></tr><tr><td class="k">Address</td><td class="v">${o.address}<br>${o.city}</td></tr></table></td></tr>
<tr><td align="center" style="padding:16px"><table cellpadding="0" cellspacing="0"><tr><td bgcolor="#7a1f1f" style="border-radius:4px;padding:12px 28px"><a href="https://tablekeep.example/manage" style="color:#fff;text-decoration:none;font-weight:bold">Manage reservation</a></td></tr></table></td></tr>
<tr><td style="padding:0 32px 24px;font-size:13px;color:#666"><b>Good to know</b><br>${o.note}</td></tr>
${social}
<tr><td align="center" style="padding:16px;font-size:11px;color:#999">TableKeep K.K., 2-1 Marunouchi, Chiyoda-ku, Tokyo<br>You are receiving this because you made a reservation. <a href="https://tablekeep.example/unsubscribe">Unsubscribe</a> | <a href="https://tablekeep.example/privacy">Privacy policy</a></td></tr>
</table></td></tr></table>`;

const flightHtml = `${preheader("SFO to HND, Mar 14")}<div style="background:#eef2f7;padding:24px"><table align="center" width="640" style="background:#fff;font-family:Arial"><tr><td style="background:#0b2a5b;padding:20px"><img src="${LOGO}" width="140" height="40" alt="Aerolux"></td></tr>
<tr><td style="padding:24px"><h1 style="font-size:24px;color:#0b2a5b">Your flight is confirmed</h1><p style="font-size:15px">Booking reference <b style="font-size:20px;letter-spacing:2px">KX7P2M</b></p>
<table width="100%" cellpadding="10" style="border-collapse:collapse"><tr style="background:#0b2a5b;color:#fff"><th align="left">Flight</th><th align="left">Departs</th><th align="left">Arrives</th><th align="left">Seat</th></tr>
<tr><td style="border-bottom:1px solid #ddd">AX 7</td><td style="border-bottom:1px solid #ddd">SFO, Mar 14, 11:20</td><td style="border-bottom:1px solid #ddd">HND, Mar 15, 15:35</td><td style="border-bottom:1px solid #ddd">32A</td></tr>
<tr><td>AX 8</td><td>HND, Mar 27, 17:10</td><td>SFO, Mar 27, 10:25</td><td>34C</td></tr></table>
<p style="font-size:15px;margin-top:20px">Total paid <s style="color:#999">$1,480.00</s> <b>$1,264.50</b></p>
<a href="https://aerolux.example/trip/KX7P2M" style="display:inline-block;background:#e4572e;color:#fff;padding:14px 30px;border-radius:24px;text-decoration:none">Check in online</a> <a href="https://aerolux.example/bags" style="display:inline-block;border:1px solid #0b2a5b;color:#0b2a5b;padding:13px 30px;border-radius:24px;text-decoration:none">Add bags</a>
<ul style="font-size:14px"><li>Check in opens 24 hours before departure.</li><li>Two checked bags of 23 kg are included.</li></ul></td></tr>
<tr><td style="padding:20px;background:#f7f7f7;font-size:11px;color:#888">&copy; 2026 Aerolux Airways. All rights reserved. Please do not reply to this email.</td></tr></table></div>`;

const ryokanHtml = `<table width="100%" style="background:#efece4"><tr><td align="center"><table width="600" style="background:#fff"><tr><td><img src="${photo("#f3b98a", "#f8e6c8", "#4b5d52")}" width="600" alt="View over Higashiyama from the ryokan" style="display:block;width:100%"></td></tr>
<tr><td style="padding:28px 36px"><div style="font:600 24px Georgia;color:#33463c">We're preparing your room</div>${SPACER}<div style="font:15px/1.6 Georgia;color:#444">Dear Alex Rivera,<br><br>Thank you for choosing Ryokan Yamabuki in Kyoto. Your garden room is held for three nights, with breakfast each morning.</div>
<table width="100%" style="margin-top:20px"><tr><td width="50%" style="padding:12px;background:#f6f3ea"><div style="font-size:11px;color:#888">CHECK-IN</div><div style="font-size:17px">Wed, Mar 18, from 15:00</div></td><td width="50%" style="padding:12px;background:#f6f3ea"><div style="font-size:11px;color:#888">CHECK-OUT</div><div style="font-size:17px">Sat, Mar 21, by 11:00</div></td></tr></table>
<table width="100%" cellpadding="6" style="margin-top:16px;font-size:14px"><tr><td>Garden room, 3 nights</td><td align="right">&yen;126,000</td></tr><tr><td>Accommodation tax</td><td align="right">&yen;1,500</td></tr><tr><td><b>Total, paid at check-in</b></td><td align="right"><b>&yen;127,500</b></td></tr></table>
<p style="font:15px/1.6 Georgia;color:#444">Dinner is served at 18:30. Please tell us about any allergies <a href="https://yamabuki.example/allergies" style="color:#33463c">on this short form</a> by March 10.</p></td></tr>
<tr><td style="padding:20px 36px;font-size:12px;color:#777;border-top:1px solid #ddd">Ryokan Yamabuki, Higashiyama-ku, Kyoto 605-0825<br>+81 75 555 0142 &middot; <a href="mailto:stay@yamabuki.example">stay@yamabuki.example</a></td></tr></table></td></tr></table>`;

const railHtml = `<div style="font-family:Helvetica;font-size:14px;max-width:560px"><p>Alex Rivera,</p><p>Your Shinkansen seats are reserved. Pick up the tickets at any JR ticket machine with your card and this number.</p><p style="font-size:22px;font-weight:bold;letter-spacing:3px">82 4471 09</p>
<table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th>Date</th><th>Train</th><th>From</th><th>To</th><th>Car / Seat</th></tr><tr><td>Mar 18</td><td>Nozomi 27</td><td>Tokyo 11:21</td><td>Kyoto 13:32</td><td>9 / 4D, 4E</td></tr><tr><td>Mar 21</td><td>Hikari 512</td><td>Kyoto 14:05</td><td>Shin-Osaka 14:19</td><td>7 / 11A, 11B</td></tr></table>
<p>Oversized baggage needs a reserved space. <a href="https://railpass.example/baggage">Add one here</a>.</p><hr><p style="font-size:11px;color:#888">This is an automated message. Rail Desk Japan. <a href="https://railpass.example/prefs">Manage preferences</a></p></div>`;

const ticketHtml = `<style>.btn a{background:#111;color:#fff;padding:14px 32px;display:inline-block;text-decoration:none}h2{font-size:22px}</style><center><table width="520"><tr><td align="center"><h2>Your tickets for Floating Lights</h2><p>Sunday, March 16, entry 10:00 to 10:30<br>2 adults</p><img src="${QR}" width="180" height="180" alt="Entry QR code"><p>Show this code at the gate. No printing needed.</p><div class="btn"><a href="https://floatinglights.example/wallet">Add to Wallet</a></div></td></tr><tr><td style="font-size:12px;color:#777;padding-top:24px">Tickets can be changed once, up to the day before. Toyosu 6-1-16, Koto-ku, Tokyo</td></tr><tr><td style="font-size:11px;color:#aaa;padding-top:16px"><a href="https://floatinglights.example/unsubscribe">Unsubscribe</a> from event updates</td></tr></table></center>`;

const from = (name: string, address: string) => ({ name, address });
const trip = { acct: "gmail", project: "Japan trip", category: "notifications" } as const;
const one = (subject: string, sender: { name: string; address: string }, days: number, text: string, html?: string): SeedThread => ({
  ...trip, subject, msgs: [{ from: sender, minsAgo: days * DAY + 40, text, seen: true, ...(html ? { html } : {}) }],
});
const TABLEKEEP = from("TableKeep", "bookings@tablekeep.example");

export const JAPAN_THREADS: SeedThread[] = [
  one("Flight confirmed: San Francisco to Tokyo", from("Aerolux", "bookings@aerolux.example"), 46, "Your flight is confirmed. Booking reference KX7P2M. SFO to HND, March 14, 11:20.", flightHtml),
  one("Your ryokan in Kyoto, March 18 to 21", from("Ryokan Yamabuki", "stay@yamabuki.example"), 41, "Thank you for choosing Ryokan Yamabuki in Kyoto. Your garden room is held for three nights.", ryokanHtml),
  one("Shinkansen seats reserved: Tokyo to Kyoto", from("Rail Desk Japan", "tickets@railpass.example"), 33, "Your Shinkansen seats are reserved. Nozomi 27, March 18, Tokyo 11:21.", railHtml),
  one("You're booked: Kikunoi Honten", TABLEKEEP, 30, "Your restaurant reservation in Kyoto is confirmed. Thursday, March 19 at 18:00, 2 guests.", tableHtml({ place: "Kikunoi Honten", city: "Kyoto", address: "459 Shimokawara-cho, Higashiyama-ku", date: "Thursday, March 19", time: "18:00", party: "2", note: "The menu is ¥22,000 per person. Cancellations within 48 hours are charged in full." })),
  one("You're booked: Sushi Aoyagi, counter for 2", TABLEKEEP, 28, "Your omakase in Tokyo is confirmed. Monday, March 16 at 19:30, 2 guests.", tableHtml({ place: "Sushi Aoyagi", city: "Tokyo", address: "3-4-9 Ginza, Chuo-ku", date: "Monday, March 16", time: "19:30", party: "2, at the counter", note: "Please arrive on time. The omakase starts for all guests together." })),
  one("Table for 2 at Izakaya Hanabi", TABLEKEEP, 26, "Your table in Tokyo is confirmed. Tuesday, March 17 at 20:00, izakaya dinner for 2.", tableHtml({ place: "Izakaya Hanabi", city: "Tokyo", address: "1-15-2 Shibuya, Shibuya-ku", date: "Tuesday, March 17", time: "20:00", party: "2", note: "There is a seat charge of ¥500 per person." })),
  one("Your tickets for Floating Lights", from("Floating Lights", "tickets@floatinglights.example"), 21, "Your tickets for Sunday, March 16, entry 10:00. 2 adults. Show the QR code at the gate.", ticketHtml),
  one("Tea ceremony class, March 20", from("Mariko Endo", "mariko@teahouse.example"), 14, "Hi Alex,\n\nYour class is set for Friday, March 20 at 10:00. Please wear socks, and come five minutes early so we can start together.\n\nThe house is behind the post office on Nene-no-Michi. Look for the blue curtain.\n\nMariko"),
  {
    ...trip, category: "people", subject: "Which nights are you in Osaka?", msgs: [
      { from: from("Hana Mori", "hana.mori@studio-orbit.com"), minsAgo: 9 * DAY, text: "I'm in Osaka from the 21st. Shall we get okonomiyaki one evening? I know a small place in Fukushima that doesn't take bookings.", seen: true },
      { from: "me", minsAgo: 8 * DAY, text: "Yes please. We arrive on the 21st too, so the 22nd or 23rd would be best.", seen: true },
    ],
  },
];
