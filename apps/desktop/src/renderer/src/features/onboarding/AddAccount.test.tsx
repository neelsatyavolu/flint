import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Account } from "@flint/core";
import { flint } from "../../lib/api";
import { AddAccount } from "./AddAccount";

afterEach(() => vi.restoreAllMocks());

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function openOther() {
  fireEvent.click(screen.getByText("Other"));
  fill("Email", "sam@fastcomet.io");
  fill("Name", "Sam Lee");
  fill("Password", "secret");
}

describe("AddAccount", () => {
  it("shows the welcome copy", () => {
    render(<AddAccount welcome onDone={() => {}} />);
    expect(screen.getByText(/^Which email do you use most/)).toBeTruthy();
  });

  it("detects servers on email blur and lets the user edit them", async () => {
    const spy = vi.spyOn(flint, "autoconfig");
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("Email"));
    expect(await screen.findByText("Servers found")).toBeTruthy();
    expect(spy).toHaveBeenCalledWith("sam@fastcomet.io");
    expect(screen.getByText(/imap\.fastcomet\.io:993 SSL/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit servers" }));
    expect((screen.getByLabelText("IMAP port") as HTMLInputElement).value).toBe("993");
  });

  it("opens the server fields when nothing is detected", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue(null);
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("Email"));
    expect(await screen.findByText(/Couldn't find the servers/)).toBeTruthy();
    expect(screen.getByLabelText("IMAP port")).toBeTruthy();
  });

  it("explains which server failed and does not add the account", async () => {
    vi.spyOn(flint, "testConnection").mockResolvedValue({ imap: "ok", smtp: "Authentication failed" });
    const add = vi.spyOn(flint, "addAccount");
    render(<AddAccount onDone={() => {}} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("Email"));
    await screen.findByText("Servers found");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText(/Outgoing mail \(SMTP smtp\.fastcomet\.io\): Authentication failed\./)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
  });

  it("validates before connecting", async () => {
    const test = vi.spyOn(flint, "testConnection");
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Other"));
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("Enter a full email address.")).toBeTruthy();
    expect(test).not.toHaveBeenCalled();
  });

  it("adds the account and reports it", async () => {
    const onDone = vi.fn<(a: Account) => void>();
    render(<AddAccount onDone={onDone} />);
    await openOther();
    fireEvent.blur(screen.getByLabelText("Email"));
    await screen.findByText("Servers found");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone.mock.calls[0]![0].email).toBe("sam@fastcomet.io");
    expect(screen.getByText(/Syncing your mail/)).toBeTruthy();
  });

  it("shows the setup panel when no Google client is saved, then saves it", async () => {
    const real = await flint.getSettings();
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...real, google: { clientId: "", clientSecret: "" } });
    const update = vi.spyOn(flint, "updateSettings");
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Google"));
    expect(await screen.findByText(/Desktop app/)).toBeTruthy();
    expect(screen.getByText(/https:\/\/mail\.google\.com\//)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByText(/ends in \.apps\.googleusercontent\.com/)).toBeTruthy();
    fill("Client ID", "1-a.apps.googleusercontent.com");
    fill("Client secret", "s");
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ google: { clientId: "1-a.apps.googleusercontent.com", clientSecret: "s" } }));
  });

  it("signs in with Google when a client exists", async () => {
    const real = await flint.getSettings();
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...real, google: { clientId: "1-a.apps.googleusercontent.com", clientSecret: "s" } });
    const onDone = vi.fn();
    render(<AddAccount onDone={onDone} />);
    fireEvent.click(screen.getByText("Google"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("goes straight to sign-in with the built-in client, and can switch to your own and back", async () => {
    const real = await flint.getSettings();
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...real, google: { clientId: "", clientSecret: "", builtIn: true } });
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Google"));
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeTruthy();
    expect(screen.queryByText(/Desktop app/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use my own Google client" }));
    expect(await screen.findByText(/Desktop app/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  });
});

describe("Outlook", () => {
  it("signs in with Microsoft, and no longer warns it may not connect", async () => {
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...(await flint.getSettings()), microsoftSignIn: true });
    const onDone = vi.fn();
    render(<AddAccount onDone={onDone} />);
    await waitFor(() => expect(screen.queryByText("May not connect")).toBeNull());
    fireEvent.click(screen.getByText("Outlook"));
    fireEvent.click(screen.getByRole("button", { name: "Sign in with Microsoft" }));
    expect(await screen.findByText("Waiting for Microsoft…")).toBeTruthy();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("falls back to a password, with the warning, in a build without Microsoft sign-in", async () => {
    render(<AddAccount onDone={() => {}} />);
    expect(screen.getByText("May not connect")).toBeTruthy();
    fireEvent.click(screen.getByText("Outlook"));
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });
});

describe("Proton Bridge", () => {
  it("has its own provider row that prefills the Bridge servers", async () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Proton Mail"));
    expect(screen.getByText(/Use the password from Proton Mail Bridge/)).toBeTruthy();
    fill("Email", "neel@xanom.co");
    fireEvent.blur(screen.getByLabelText("Email"));
    expect(await screen.findByText(/IMAP 127\.0\.0\.1:1143 STARTTLS · SMTP 127\.0\.0\.1:1025 SSL/)).toBeTruthy();
  });

  it("shows the Bridge servers before an address is typed, including under Edit servers", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Proton Mail"));
    expect(screen.getByText(/IMAP 127\.0\.0\.1:1143 STARTTLS · SMTP 127\.0\.0\.1:1025 SSL/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit servers" }));
    expect((screen.getByLabelText("IMAP server") as HTMLInputElement).value).toBe("127.0.0.1");
    expect(screen.getAllByDisplayValue("1143")).toHaveLength(1);
    expect(screen.getAllByDisplayValue("1025")).toHaveLength(1);
  });

  it("doesn't call empty placeholder servers found", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Other"));
    fireEvent.click(screen.getByRole("button", { name: "Edit servers" }));
    expect(screen.queryByText("Servers found")).toBeNull();
  });

  it("switches to the Bridge note when autoconfig reports the hint", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue({ imapHost: "127.0.0.1", imapPort: 1143, imapSecure: false, smtpHost: "127.0.0.1", smtpPort: 1025, smtpSecure: true, username: "neel@xanom.co", hint: "proton_bridge" } as never);
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Other"));
    expect(screen.queryByText(/Proton Mail Bridge/)).toBeNull();
    fill("Email", "neel@xanom.co");
    fireEvent.blur(screen.getByLabelText("Email"));
    expect(await screen.findByText(/Use the password from Proton Mail Bridge/)).toBeTruthy();
    expect(screen.getByText(/127\.0\.0\.1:1143 STARTTLS/)).toBeTruthy();
  });

  it("shows a Google no-Gmail error in a well with a way to Proton", async () => {
    const real = await flint.getSettings();
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...real, google: { clientId: "1-a.apps.googleusercontent.com", clientSecret: "s" } });
    vi.spyOn(flint, "addGoogleAccount").mockRejectedValue(new Error("This Google account doesn't have a Gmail inbox. Its mail is hosted by Proton Mail."));
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Google"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    expect(await screen.findByText(/doesn't have a Gmail inbox/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Set up Proton Mail" }));
    expect(screen.getByText(/Use the password from Proton Mail Bridge/)).toBeTruthy();
  });
});

describe("Send-only address", () => {
  it("asks only for the SMTP server and adds the account as send-only", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue(null);
    const add = vi.spyOn(flint, "addAccount");
    const onDone = vi.fn();
    render(<AddAccount onDone={onDone} />);
    fireEvent.click(screen.getByText("Send-only address"));
    fill("Email", "billing@relay.example");
    fireEvent.blur(screen.getByLabelText("Email"));
    expect(await screen.findByLabelText("SMTP server")).toBeTruthy();
    expect(screen.queryByLabelText("IMAP server")).toBeNull();
    fill("Name", "Billing");
    fill("Password", "secret");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByText("Enter the SMTP server name.")).toBeTruthy();
    fill("SMTP server", "smtp.relay.example");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ email: "billing@relay.example", sendOnly: true }));
  });

  it("offers Google's own sign-in for a Gmail address", async () => {
    vi.spyOn(flint, "autoconfig").mockResolvedValue({ imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true, username: "me@gmail.com" } as never);
    const google = vi.spyOn(flint, "addGoogleAccount");
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Send-only address"));
    fill("Email", "me@gmail.com");
    fireEvent.blur(screen.getByLabelText("Email"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google instead" }));
    await waitFor(() => expect(google).toHaveBeenCalledWith({ sendOnly: true }));
  });

  it("offers Microsoft's own sign-in for an Outlook address", async () => {
    vi.spyOn(flint, "getSettings").mockResolvedValue({ ...(await flint.getSettings()), microsoftSignIn: true });
    vi.spyOn(flint, "autoconfig").mockResolvedValue({ imapHost: "outlook.office365.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.office365.com", smtpPort: 587, smtpSecure: false, username: "me@outlook.com" } as never);
    const microsoft = vi.spyOn(flint, "addMicrosoftAccount");
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Send-only address"));
    fill("Email", "me@outlook.com");
    fireEvent.blur(screen.getByLabelText("Email"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with Microsoft instead" }));
    await waitFor(() => expect(microsoft).toHaveBeenCalledWith({ sendOnly: true }));
  });

  it("goes back to the list of providers", () => {
    render(<AddAccount onDone={() => {}} />);
    fireEvent.click(screen.getByText("Send-only address"));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("iCloud")).toBeTruthy();
  });
});
