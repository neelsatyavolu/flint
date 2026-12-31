import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate, openDb } from "./open";
import { MIGRATIONS } from "./schema";

describe("openDb", () => {
  it("applies every migration and supports FTS5", () => {
    const db = openDb(":memory:");
    const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    expect(user_version).toBe(MIGRATIONS.length);
    db.prepare("INSERT INTO messages_fts (rowid, subject, from_text, to_text, body_text) VALUES (1, 'Quarterly plan', 'a@b.c', '', 'budget')").run();
    const hit = db.prepare("SELECT rowid FROM messages_fts WHERE messages_fts MATCH 'budget'").get() as { rowid: number };
    expect(hit.rowid).toBe(1);
  });

  it("migration 8 backfills signatures.account_ids from account_id", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = 0; v < 7; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 7");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('acc1', 'a@x.co', 'imap', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0)`);
    db.exec(`INSERT INTO signatures (name, html, account_id, default_new, default_reply, updated_at) VALUES ('Mine', '<p>a</p>', 'acc1', 1, 0, 0), ('Shared', '<p>s</p>', NULL, 0, 1, 0)`);
    migrate(db);
    const rows = db.prepare("SELECT name, account_ids, account_id FROM signatures ORDER BY id").all() as { name: string; account_ids: string; account_id: string | null }[];
    expect(rows.map((r) => [r.name, JSON.parse(r.account_ids), r.account_id])).toEqual([["Mine", ["acc1"], "acc1"], ["Shared", [], null]]);
  });

  it("migration 9 adds the calendar tables and flags without touching existing rows", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (let v = 0; v < 8; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 8");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('acc1', 'a@x.co', 'gmail', 'oauth_google', 'h', 993, 1, 'h', 465, 1, 'a', 0)`);
    migrate(db);
    expect(db.prepare("SELECT calendar_scope FROM accounts WHERE id = 'acc1'").get()).toEqual({ calendar_scope: 0 });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('invites', 'invite_responses') ORDER BY name").all();
    expect(tables).toEqual([{ name: "invite_responses" }, { name: "invites" }]);
    db.exec("INSERT INTO invite_responses (account_id, uid, response, via, responded_at) VALUES ('acc1', 'u1', 'accepted', 'imip', 1)");
    expect(() => db.exec("INSERT INTO invite_responses (account_id, uid, response, via, responded_at) VALUES ('acc1', 'u1', 'declined', 'imip', 2)")).toThrow();
    db.exec("DELETE FROM accounts WHERE id = 'acc1'");
    expect(db.prepare("SELECT COUNT(*) AS n FROM invite_responses").get()).toEqual({ n: 0 });
  });

  it("migration 20 takes trashed Gmail mail out of the labels it kept", () => {
    const db = new DatabaseSync(":memory:");
    for (let v = 0; v < 19; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 19");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('g', 'a@x.co', 'gmail', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0);
             INSERT INTO folders (id, account_id, path, name, role) VALUES (1,'g','Trash','Trash','trash'), (2,'g','Drafts','Drafts','drafts'), (3,'g','INBOX','Inbox','inbox'), (4,'g','All','All','all');
             INSERT INTO threads (id, account_id, thread_key, subject, last_date) VALUES (1,'g','k','s',0)`);
    const add = (id: number, folder: number, members: number[]) => {
      db.prepare("INSERT INTO messages (id, account_id, thread_id, folder_id, uid, date) VALUES (?,'g',1,?,?,0)").run(id, folder, id);
      for (const f of members) db.prepare("INSERT INTO message_folders (message_id, folder_id) VALUES (?,?)").run(id, f);
    };
    add(1, 1, [1, 2]); // a deleted draft
    add(2, 1, [3, 4]); // being moved back to the inbox
    add(3, 4, [4, 2]); // a draft
    migrate(db);
    const members = db.prepare("SELECT message_id AS m, folder_id AS f FROM message_folders ORDER BY 1, 2").all().map((r) => [r.m, r.f]);
    expect(members).toEqual([[1, 1], [2, 3], [2, 4], [3, 2], [3, 4]]);
  });

  it("migration 22 marks Gmail drafts, and nothing else", () => {
    const db = new DatabaseSync(":memory:");
    for (let v = 0; v < 21; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 21");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at)
             VALUES ('g', 'a@x.co', 'gmail', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0);
             INSERT INTO folders (id, account_id, path, name, role) VALUES (1,'g','All','All','all'), (2,'g','Drafts','Drafts','drafts'), (3,'g','Sent','Sent','sent');
             INSERT INTO threads (id, account_id, thread_key, subject, last_date) VALUES (1,'g','k','s',9);
             INSERT INTO messages (id, account_id, thread_id, folder_id, uid, date) VALUES (1,'g',1,1,1,9), (2,'g',1,1,2,5);
             INSERT INTO message_folders (message_id, folder_id) VALUES (1,1), (1,2), (2,1), (2,3)`);
    migrate(db);
    expect(db.prepare("SELECT id, draft FROM messages ORDER BY id").all().map((r) => [r.id, r.draft])).toEqual([[1, 1], [2, 0]]);
    // The conversation is dated by its mail again, not by the draft.
    expect(db.prepare("SELECT last_date AS at FROM threads").get()).toMatchObject({ at: 5 });
  });

  it("migration 24 moves a send-only account's own copies clear of the server's numbers", () => {
    const db = new DatabaseSync(":memory:");
    for (let v = 0; v < 23; v++) db.exec(MIGRATIONS[v]!);
    db.exec("PRAGMA user_version = 23");
    db.exec(`INSERT INTO accounts (id, email, provider, auth_kind, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, created_at, send_only)
             VALUES ('s', 's@x.co', 'gmail', 'password', 'h', 993, 1, 'h', 465, 1, 's', 0, 1), ('a', 'a@x.co', 'imap', 'password', 'h', 993, 1, 'h', 465, 1, 'a', 0, 0);
             INSERT INTO folders (id, account_id, path, name, role) VALUES (1,'s','Sent','Sent','sent'), (2,'a','Sent','Sent','sent');
             INSERT INTO threads (id, account_id, thread_key, subject, last_date) VALUES (1,'s','k','s',0), (2,'a','k','s',0);
             INSERT INTO messages (id, account_id, thread_id, folder_id, uid, date) VALUES (1,'s',1,1,1,0), (2,'s',1,1,2,0), (3,'a',2,2,1,0)`);
    migrate(db);
    expect(db.prepare("SELECT id, uid FROM messages ORDER BY id").all().map((r) => [r.id, r.uid])).toEqual([[1, -1], [2, -2], [3, 1]]);
  });

  it("migration 15 creates hot-path and covering indexes and configures pragmas", () => {
    const db = openDb(":memory:");
    const indexes = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name),
    );
    for (const expected of [
      "attachments_message",
      "connector_deliveries_row",
      "scheduled_sends_draft",
      "drafts_server_msgid",
      "drafts_server_uid",
      "messages_invite_unchecked",
      "reminders_thread",
      "reminders_msgid",
      "agent_activity_agent",
      "agent_activity_status",
      "messages_meta_cover",
      "messages_thread_meta",
    ]) {
      expect(indexes.has(expected), `missing index ${expected}`).toBe(true);
    }
    expect(db.prepare("PRAGMA cache_size").get()).toEqual({ cache_size: -32000 });
    expect(db.prepare("PRAGMA temp_store").get()).toEqual({ temp_store: 2 });
  });
});
