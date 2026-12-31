/** Text for `penfold help agents`. apps/cli/AGENTS.md and docs/AGENTS.md hold the same text; a test keeps them equal. */
export const AGENT_GUIDE = `Penfold for scripts and AI agents

Penfold must be running. Every command accepts --json (machine output on stdout) and
--as <name> (the name shown in Agent Activity; default $FLINT_AGENT or "cli").

IDs (all positive integers)
  thread id       "penfold list", "penfold search", "penfold invites"; used by read, archive, trash, pin, snooze, move, reply, forward, summarize, rsvp
  message id      printed as "Message N" in "penfold read"; used by unsubscribe
  attachment id   printed in "penfold read" as "attachment N"; used by "penfold attachment"
  draft id        printed by draft, reply, forward; used by send, draft-delete
  scheduled id    "penfold queue", and the scheduledId from "penfold send --json"; used by cancel
  tracked id      "penfold receipts"; used by "penfold receipts <id>"
  undo token      printed after every thread action as "Undo: penfold undo <token>"

Exit codes
  0   success
  1   runtime error (not found, invalid input, permission denied, conflict)
  2   Penfold is not running, or the watch stream ended
  64  usage error (unknown command or option)
With --json, errors are one JSON line on stderr: {"ok":false,"error":{"code":"...","message":"..."}}.
Codes: not_found, invalid, auth, network, permission, conflict, ai_not_connected, internal, usage.

JSON on success (stdout)
  list, search    {"items":[{id,subject,participants,unreadCount,lastDate,...}],"bundles":[],"nextCursor":null}
  read            {id,accountId,subject,messages:[{id,from,to,cc,date,text,html,attachments:[{id,filename,size}]}]}
  archive, trash, pin, unpin, mark-read, unread, spam, mute, unmute, unsnooze, move, snooze
                  {undoToken,threadIds}
  draft, reply, forward   the draft {id,to,cc,subject,...}
  send            {scheduledId,sendAt,undoUntil,status}   status: pending, awaiting_approval, failed, cancelled
  cancel          the draft that was kept
  queue           [{id,draftId,subject,to,sendAt,status,requestedBy}]
  drafts          [{id,to,subject,...}]
  folders         [{id,account,name,role,unread}]
  attachment      {path}
  receipts        list: [{trackedId,subject,summary}]; with an id: {recipients:[{email,status,openCount}]}
  invites         [{threadId,accountId,subject,invite:{title,start,end,allDay,state,yourResponse,organizerName}}]
  rsvp            the invitation {title,start,end,yourResponse,yourNote,...}
  watch           one event per line: {"type":"new_mail"|"receipt"|"send"|"mail_changed"|"sync"|...}

Approval flow
  Settings, Agents sets what agents may do. With sending on "ask", "penfold send" returns status
  awaiting_approval and nothing is sent until the user approves it in Agent Activity (or you
  cancel it with "penfold cancel <scheduledId>"). With "deny", send fails with code permission.
  "penfold unsubscribe" and "penfold rsvp" are refused while sending is "ask" or "deny", because they send mail
  (or change the user's calendar) without an approval step.
  The user can let agents they name send without asking. For those agents "ask" works like "allow".
  Penfold goes by the name you pass with --as, so always pass your own, never another agent's.
  With modify on "deny", only read commands work.

Search operators ("penfold search <query>")
  from: to: cc: subject: in: account:   in: takes inbox, sent, drafts, trash, spam, archive or a folder name
  has:attachment   is:unread  is:read  is:pinned  is:snoozed  is:muted   before:YYYY-MM-DD  after:YYYY-MM-DD
  filename:menu.pdf   older_than:7d  newer_than:2w (d, w, m, y)   larger:5m  smaller:500k
  A leading - negates ("-from:news"), "quoted phrases" match exactly.
  Anything else (label:, bcc:) is treated as plain text and a warning goes to stderr.
  Only recent mail is on this computer. Add --server to also search the mail server for older matches.

Recipes
  Triage unread people mail
    penfold list --unread --category people --limit 25 --json
    penfold read <threadId>                 # text; HTML mail is converted, links shown as [text](url)
    penfold archive <threadId>              # or pin, snooze <id> tomorrow, move <id> Receipts
  Summarize a thread
    penfold summarize <threadId>            # uses the connected AI; or read it and summarize yourself
  Draft a reply (never sends by itself)
    penfold reply <threadId> --body "Thanks, on it."   # prints: Draft 12 created.
    penfold send 12                         # queues it; with sending on "ask" it waits for the user
  Answer a calendar invitation
    penfold invites                         # upcoming invitations, YOU = your current answer
    penfold rsvp <threadId> yes             # or maybe, no; --note "text" is sent to the organizer
  Find an attachment
    penfold search "has:attachment from:cindy invoice" --json
    penfold read <threadId>                 # lists "attachment N"
    penfold attachment <N>                  # saves the file and prints its path

Triage loop
  penfold list --unread --limit 25 --json
  penfold read <threadId> --json
  penfold archive <threadId>            # or: pin, snooze <id> tomorrow, move <id> Receipts, spam, mute
  penfold undo <token>                  # if it was a mistake

Reply loop
  penfold reply <threadId> --body "Thanks, on it."      # prints: Draft 12 created.
  penfold send 12                                       # queues it for the undo window
  penfold cancel <scheduledId>                          # within the undo window

React to new mail
  penfold watch --type new_mail,receipt --reconnect
`;
