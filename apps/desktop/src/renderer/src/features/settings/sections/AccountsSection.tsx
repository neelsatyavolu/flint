import { useEffect, useRef, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";
import type { Account } from "@flint/core";
import { flint } from "../../../lib/api";
import { Avatar, Button, Toggle, useToast } from "../../../ui";
import { AddAccount } from "../../onboarding/AddAccount";
import { AccountDetail } from "../accounts/AccountDetail";
import { accountStatus } from "../accounts/accountStatus";
import { SectionPage } from "../fields";
import { errorText, useAccounts, useUpdateAccount } from "../useAccounts";
import styles from "../settings.module.css";

/** The deep-link page under Accounts: "<id>" expands that account, "<id>/reauth" also starts signing in again. */
export function accountPage(page: string | undefined): { accountId: string; reauth: boolean } | null {
  const [accountId, action] = (page ?? "").split("/");
  return accountId ? { accountId, reauth: action === "reauth" } : null;
}

export function AccountsSection({ page }: { page?: string }) {
  const toast = useToast();
  const { accounts, loading, refetch, syncOf } = useAccounts();
  const update = useUpdateAccount();
  const target = accountPage(page);
  const [open, setOpen] = useState<string | null>(target?.accountId ?? null);
  const [adding, setAdding] = useState(false);
  const [reauth, setReauth] = useState<Account | null>(null);
  const linked = useRef(false);

  // "accounts/<id>/reauth" (the sync button's Sign in again): open the password dialog once the account has loaded.
  useEffect(() => {
    if (linked.current || !target?.reauth || !accounts) return;
    linked.current = true;
    const a = accounts.find((x) => x.id === target.accountId);
    if (a?.authKind === "password") setReauth(a);
  }, [accounts, target?.accountId, target?.reauth]);

  const patch = async (id: string, p: Parameters<typeof update>[1]) => {
    const ok = await update(id, p);
    if (ok) refetch();
    return ok;
  };

  const remove = async (id: string) => {
    try {
      await flint.removeAccount(id);
      setOpen(null);
      refetch();
    } catch (err) {
      toast.show({ message: errorText(err, "Couldn't remove the account. Try again."), level: "error" });
    }
  };

  const signIn = async (a: Account) => {
    if (a.authKind !== "password") {
      const microsoft = a.authKind === "oauth_microsoft";
      try {
        await (microsoft ? flint.addMicrosoftAccount({ accountId: a.id }) : flint.addGoogleAccount());
        refetch();
      } catch (err) {
        toast.show({ message: errorText(err, `${microsoft ? "Microsoft" : "Google"} sign-in didn't finish. Try again.`), level: "error" });
      }
    } else {
      setReauth(a);
    }
  };

  const list = accounts ?? [];
  return (
    <SectionPage
      title="Accounts"
      description="Switch an account off to pause it. Its mail stays on this computer."
      actions={<Button variant="primary" icon={<Plus size={14} strokeWidth={1.5} />} onClick={() => setAdding(true)}>Add account</Button>}
    >
      <div className={styles.listTop}>
        {list.map((a) => {
          const status = accountStatus(a, syncOf(a.id));
          const isOpen = open === a.id;
          return (
            <div key={a.id} className={styles.hair}>
              <div className={`${styles.row} ${styles.rowBare}`}>
                <button
                  type="button"
                  className={`${styles.rowGrow} ${styles.bareBtn} ${styles.disclosure}`}
                  aria-expanded={isOpen}
                  aria-label={`${a.email}, ${isOpen ? "hide" : "show"} details`}
                  onClick={() => setOpen(isOpen ? null : a.id)}
                >
                  <Avatar address={a.email} name={a.name} accountId={a.id} size={32} />
                  <span className={styles.rowGrow}>
                    <span className={`${styles.rowTitle} ${styles.block}`}>{a.email}</span>
                    <span className={`${styles.mono} ${status.tone === "ok" ? styles.muted : styles[status.tone]} ${styles.block}`}>{a.name} · {status.text}</span>
                  </span>
                  <ChevronDown size={16} strokeWidth={1.5} className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ""}`} aria-hidden />
                </button>
                <Toggle checked={a.enabled} label={a.sendOnly ? `Send from ${a.email}` : `Sync ${a.email}`} onChange={(enabled) => void patch(a.id, { enabled })} />
              </div>
              {isOpen ? (
                <AccountDetail
                  account={a}
                  sync={syncOf(a.id)}
                  onPatch={(p) => patch(a.id, p)}
                  onRemove={() => remove(a.id)}
                  onSignIn={() => signIn(a)}
                  onChanged={refetch}
                />
              ) : null}
            </div>
          );
        })}
        {!loading && list.length === 0 ? <p className={styles.empty}>No accounts yet. Add one to start syncing.</p> : null}
      </div>

      {adding ? <AddAccount onDone={() => { setAdding(false); refetch(); }} onCancel={() => setAdding(false)} /> : null}
      {reauth ? <AddAccount reauth={reauth} onDone={() => { setReauth(null); refetch(); }} onCancel={() => setReauth(null)} /> : null}
    </SectionPage>
  );
}
