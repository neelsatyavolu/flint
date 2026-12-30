import { useState, type JSX } from "react";
import { AddAccount } from "./features/onboarding/AddAccount";
import { GetSetUp } from "./features/onboarding/GetSetUp";
import { AppDataProvider } from "./shell/AppDataProvider";
import { AppShell } from "./shell/AppShell";
import { useAppCore } from "./state/AppContext";
import { ErrorBoundary } from "./ui/ErrorBoundary";

function Routes(): JSX.Element {
  const { accounts, refreshAccounts } = useAppCore();
  // Set when the first account is added, until the user opens the inbox.
  const [settingUp, setSettingUp] = useState(false);
  if (accounts.length === 0) return <AddAccount welcome onDone={() => { setSettingUp(true); refreshAccounts(); }} />;
  return settingUp ? <GetSetUp onDone={() => setSettingUp(false)} /> : <AppShell />;
}

/** Inside the toast provider, so toasts keep working on the crash plane. main.tsx wraps everything once more. */
export function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <AppDataProvider>
        <Routes />
      </AppDataProvider>
    </ErrorBoundary>
  );
}
