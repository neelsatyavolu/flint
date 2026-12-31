import type { Provider, ServerConfig } from "@flint/core";

export type ProviderId = "gmail-app" | "icloud" | "outlook" | "yahoo" | "fastmail" | "proton-bridge" | "other";

export type ProviderPreset = {
  id: ProviderId;
  label: string;
  /** What someone should know before picking this row. */
  note?: string;
  provider: Provider;
  /** Known servers. Null means detect them from the address. */
  servers: ((email: string) => ServerConfig) | null;
  /** What the user needs to know before the password field makes sense. */
  passwordHint: string;
  /** How to get that password, one action per line. */
  steps?: string[];
  helpUrl?: string;
  helpLabel?: string;
};

const cfg = (email: string, imapHost: string, smtpHost: string, smtpPort: number, smtpSecure: boolean): ServerConfig => ({
  imapHost, imapPort: 993, imapSecure: true, smtpHost, smtpPort, smtpSecure, username: email,
});

/** Shown wherever Penfold points at Proton Mail Bridge. */
export const PROTON_BRIDGE_HINT = "Use the password from Proton Mail Bridge, not your Proton password. Bridge has to be running on this computer.";

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "gmail-app", label: "Gmail with an app password", provider: "gmail",
    servers: (e) => cfg(e, "imap.gmail.com", "smtp.gmail.com", 465, true),
    passwordHint: "Use a 16-character app password, not your Google password. Google only offers app passwords when 2-Step Verification is on.",
    steps: ["Open Google's app passwords page and sign in.", "Name it Penfold and choose Create.", "Copy the 16 characters and paste them below."],
    helpUrl: "https://myaccount.google.com/apppasswords", helpLabel: "Create an app password",
  },
  {
    id: "icloud", label: "iCloud", provider: "imap",
    servers: (e) => cfg(e, "imap.mail.me.com", "smtp.mail.me.com", 587, false),
    passwordHint: "Use an app-specific password from your Apple Account, not your Apple Account password.",
    steps: ["Open your Apple Account and sign in.", "Choose Sign-In and Security, then App-Specific Passwords.", "Add one called Penfold, then paste it below."],
    helpUrl: "https://account.apple.com/account/manage", helpLabel: "Open Apple Account",
  },
  {
    id: "outlook", label: "Outlook", note: "May not connect", provider: "imap",
    servers: (e) => cfg(e, "outlook.office365.com", "smtp.office365.com", 587, false),
    passwordHint: "Microsoft now refuses passwords from mail apps for Outlook.com and Hotmail, and for most work and school accounts. Penfold can only connect if yours still allows them.",
  },
  {
    id: "yahoo", label: "Yahoo", provider: "imap",
    servers: (e) => cfg(e, "imap.mail.yahoo.com", "smtp.mail.yahoo.com", 465, true),
    passwordHint: "Use an app password, not your Yahoo password.",
    steps: ["Open Yahoo Account Security and sign in.", "Create an app password called Penfold.", "Copy it and paste it below."],
    helpUrl: "https://login.yahoo.com/account/security", helpLabel: "Open Yahoo Account Security",
  },
  {
    id: "fastmail", label: "Fastmail", provider: "imap",
    servers: (e) => cfg(e, "imap.fastmail.com", "smtp.fastmail.com", 465, true),
    passwordHint: "Use an app password, not your Fastmail password.",
    steps: ["Open Fastmail's Privacy and Security settings.", "Create an app password called Penfold, with access to mail.", "Copy it and paste it below."],
    helpUrl: "https://app.fastmail.com/settings/security/devicekeys", helpLabel: "Open Fastmail app passwords",
  },
  {
    id: "proton-bridge", label: "Proton Mail", note: "Needs Proton's Bridge", provider: "imap",
    // Proton Bridge listens on this computer: IMAP 1143 with STARTTLS, SMTP 1025 with SSL.
    servers: (e) => ({ imapHost: "127.0.0.1", imapPort: 1143, imapSecure: false, smtpHost: "127.0.0.1", smtpPort: 1025, smtpSecure: true, username: e }),
    passwordHint: PROTON_BRIDGE_HINT,
    steps: ["Install Proton Mail Bridge and sign in. It needs a paid Proton plan.", "In Bridge, open your account and its mailbox details.", "Copy the password shown there and paste it below."],
    helpUrl: "https://proton.me/mail/bridge", helpLabel: "Get Proton Mail Bridge",
  },
  {
    id: "other", label: "Other", note: "Any provider with IMAP", provider: "imap", servers: null,
    passwordHint: "The password for this mailbox. Penfold looks up the servers from your address.",
  },
];

export function presetById(id: ProviderId): ProviderPreset {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1]!;
}
