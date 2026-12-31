import { rollupCategory } from "../categorize";
import type { Category, MessageRowId, ThreadId } from "../types";
import { asCategory } from "./mappers";
import { chunks, Sql } from "./sql";

/** Recomputes subject, last_date, category and pinned from a thread's messages. Deletes the thread when it has none. Returns false when deleted. */
export function recomputeThread(q: Sql, threadId: ThreadId): boolean {
  const all = q.all<{ subject: string; date: number; category: string | null; flagged: number; draft: number }>(
    "SELECT subject, date, category, flagged, draft FROM messages WHERE thread_id = ? ORDER BY date, id", threadId,
  );
  // Server drafts do not count toward the conversation's date, subject or category unless they are all there is.
  const rows = all.some((r) => r.draft === 0) ? all.filter((r) => r.draft === 0) : all;
  if (all.length === 0) {
    q.run("DELETE FROM threads WHERE id = ?", threadId);
    return false;
  }
  const category: Category = rollupCategory(rows.map((r) => ({ category: asCategory(r.category), date: r.date })));
  const lastDate = rows.reduce((m, r) => Math.max(m, r.date), 0);
  const pinned = rows.some((r) => r.flagged === 1);
  q.run("UPDATE threads SET subject = ?, last_date = ?, category = ?, pinned = ? WHERE id = ?", rows[0]!.subject, lastDate, category, pinned, threadId);
  return true;
}

export function recomputeThreads(q: Sql, ids: Iterable<ThreadId>): void {
  for (const id of new Set(ids)) recomputeThread(q, id);
}

/** Deletes messages (and their search rows), then recomputes the threads they were in. Returns those thread ids. */
export function deleteMessages(q: Sql, ids: readonly MessageRowId[]): ThreadId[] {
  if (ids.length === 0) return [];
  const threads = new Set<ThreadId>();
  const filed: FiledMail[] = [];
  for (const part of chunks(ids)) {
    const marks = Sql.marks(part.length);
    for (const r of q.all<{ thread_id: number }>(`SELECT DISTINCT thread_id FROM messages WHERE id IN (${marks})`, ...part)) threads.add(r.thread_id);
    filed.push(...q.all<FiledMail>(
      `SELECT m.thread_id, m.account_id, m.message_id, t.project_id, g.category, g.subcategory, COALESCE(g.manual, 0) AS manual
       FROM messages m JOIN threads t ON t.id = m.thread_id LEFT JOIN project_groups g ON g.thread_id = t.id AND g.project_id = t.project_id
       WHERE m.id IN (${marks}) AND t.project_id IS NOT NULL AND m.message_id IS NOT NULL`, ...part));
    q.run(`DELETE FROM messages_fts WHERE rowid IN (${marks})`, ...part);
    q.run(`DELETE FROM messages WHERE id IN (${marks})`, ...part);
  }
  recomputeThreads(q, threads);
  for (const f of filed) {
    if (q.get("SELECT 1 FROM threads WHERE id = ?", f.thread_id)) continue;
    q.run("INSERT OR REPLACE INTO filed_mail (account_id, message_id, project_id, category, subcategory, manual) VALUES (?,?,?,?,?,?)", f.account_id, f.message_id, f.project_id, f.category, f.subcategory, f.manual);
  }
  return [...threads];
}

type FiledMail = { thread_id: number; account_id: string; message_id: string; project_id: number; category: string | null; subcategory: string | null; manual: number };

/** A message that left this computer with its conversation and came back, from another folder: its conversation returns to the project it was in. */
export function refile(q: Sql, accountId: string, messageId: string | null, threadId: ThreadId): void {
  if (messageId === null) return;
  const f = q.get<FiledMail>("SELECT * FROM filed_mail WHERE account_id = ? AND message_id = ?", accountId, messageId);
  if (!f) return;
  q.run("DELETE FROM filed_mail WHERE account_id = ? AND message_id = ?", accountId, messageId);
  if (q.run("UPDATE threads SET project_id = ? WHERE id = ? AND project_id IS NULL", f.project_id, threadId).changes === 0 || f.category === null) return;
  q.run("INSERT OR REPLACE INTO project_groups (thread_id, project_id, category, subcategory, manual) VALUES (?,?,?,?,?)", threadId, f.project_id, f.category, f.subcategory, f.manual);
}
