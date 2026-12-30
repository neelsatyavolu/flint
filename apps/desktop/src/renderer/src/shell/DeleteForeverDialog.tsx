import { flint } from "../lib/api";
import { useAppCore } from "../state/AppContext";
import { runDeleteRequest, useDeleteRequest } from "../state/deleteForever";
import { listStore } from "../state/listStore";
import { navStore } from "../state/nav";
import { Button, Dialog, useToast } from "../ui";

/** The one question before mail is gone for good. */
export function DeleteForeverDialog() {
  const request = useDeleteRequest((s) => s.request);
  const { accounts, settings } = useAppCore();
  const toast = useToast();
  if (!request) return null;
  const close = () => useDeleteRequest.setState({ request: null });
  const folder = request.kind === "empty" && request.role === "spam" ? "Spam" : "Trash";
  const account = request.kind === "empty" && request.accountId ? accounts.find((a) => a.id === request.accountId)?.email : undefined;
  const many = request.kind === "threads" && request.ids.length > 1;
  const where = account ? ` in ${account}` : accounts.filter((a) => !a.sendOnly).length > 1 ? " in every account" : "";
  return (
    <Dialog
      open
      onClose={close}
      title={request.kind === "empty" ? `Empty ${folder}?` : many ? `Delete ${request.ids.length} conversations forever?` : "Delete this conversation forever?"}
      footer={
        <>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button variant="danger" onClick={() => {
            close();
            void runDeleteRequest({ api: flint, list: listStore, nav: navStore, notify: (t) => void toast.show(t), getSettings: () => settings }, request);
          }}>{request.kind === "empty" ? `Empty ${folder}` : "Delete forever"}</Button>
        </>
      }
    >
      <p className="t-body" style={{ color: "var(--fg-2)" }}>
        {request.kind === "empty"
          ? `Everything in ${folder}${where} is deleted from the mail server too, including mail that isn't on this computer. You can't undo this.`
          : `${many ? "They are" : "It is"} deleted from the mail server too. You can't undo this.`}
      </p>
    </Dialog>
  );
}
