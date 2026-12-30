import { tx } from "../db/open";
import type { ConnectorConnection, ConnectorManifest, Rule } from "../types";
import { FlintError } from "../types";
import { evaluateRules, senderMatchesBlocked } from "../rules";
import { bodyTextFor } from "./fts";
import { addresses } from "./mappers";
import { RulesRepo } from "./rulesRepo";
import { parseJson, type Sql } from "./sql";

export type ConnectorEvalContext = {
  blocked?: ReadonlySet<string>;
  rules?: readonly Rule[];
  excludedFolderPaths?: ReadonlySet<string>;
  bodyText?: string;
};

export const CONNECTOR_DAY = 86_400_000;
export type ConnectorDelivery = {
  connection_id: string; message_id: string; message_row_id: number | null;
  state: "pending" | "delivered" | "failed" | "skipped";
  attempts: number; created_at: number; first_attempt: number | null; next_attempt: number;
};
type ConnectionRow = {
  id: string; manifest_url: string; manifest_json: string; pending_manifest_json: string | null;
  status: ConnectorConnection["status"]; checked_at: number; last_delivery: number | null; delivered_count: number;
};
function connection(r: ConnectionRow): ConnectorConnection {
  return {
    id: r.id, manifestUrl: r.manifest_url, manifest: JSON.parse(r.manifest_json) as ConnectorManifest,
    pendingManifest: r.pending_manifest_json ? JSON.parse(r.pending_manifest_json) as ConnectorManifest : null,
    status: r.status, lastDelivery: r.last_delivery, deliveredCount: r.delivered_count,
  };
}

/** Checks every folder membership, including Gmail labels, rather than only the source mailbox. */
const ELIGIBLE = `m.draft = 0
  AND NOT EXISTS (SELECT 1 FROM folders f WHERE f.id = m.folder_id AND f.role IN ('spam','trash','sent','drafts'))
  AND NOT EXISTS (SELECT 1 FROM message_folders mf JOIN folders f ON f.id = mf.folder_id
    WHERE mf.message_id = m.id AND f.role IN ('spam','trash','sent','drafts'))`;

const DELIVERY_ID = "COALESCE(NULLIF(m.message_id, ''), CAST(m.id AS TEXT))";

/** Fast check used to skip per-message connector eligibility work when no connectors can receive deliveries. */
export function hasActiveConnectors(q: Sql): boolean {
  return q.get("SELECT 1 FROM connector_connections WHERE status IN ('active','needs_approval') LIMIT 1") !== undefined;
}

/** Ingest may skip rule evaluation during history sync. Export always applies the current privacy filters. */
function connectorEligible(q: Sql, id: number, ctx?: ConnectorEvalContext): boolean {
  const cols = ctx?.bodyText !== undefined
    ? "m.account_id, m.from_json, m.to_json, m.cc_json, m.bcc_json, m.subject, m.headers_json, m.has_attachments"
    : "m.account_id, m.from_json, m.to_json, m.cc_json, m.bcc_json, m.subject, m.text_body, m.html_body, m.headers_json, m.has_attachments";
  const message = q.get<{
    account_id: string; from_json: string; to_json: string; cc_json: string; bcc_json: string;
    subject: string; text_body?: string | null; html_body?: string | null; headers_json: string; has_attachments: number;
  }>(`SELECT ${cols} FROM messages m WHERE m.id = ? AND ${ELIGIBLE}`, id);
  if (!message) return false;
  const rulesRepo = ctx?.blocked === undefined || ctx?.rules === undefined ? new RulesRepo(q) : null;
  const from = addresses(message.from_json);
  const blocked = ctx?.blocked ?? rulesRepo!.blockedPatterns();
  if (from.some((sender) => senderMatchesBlocked(sender.address, blocked))) return false;
  const rulesList = ctx?.rules ?? rulesRepo!.listRulesFor(message.account_id);
  const body = ctx?.bodyText !== undefined ? ctx.bodyText : bodyTextFor(message.text_body, message.html_body);
  const actions = evaluateRules(rulesList, {
    accountId: message.account_id, from, to: addresses(message.to_json), cc: addresses(message.cc_json), bcc: addresses(message.bcc_json),
    subject: message.subject, body,
    headers: parseJson<Record<string, string>>(message.headers_json, {}), hasAttachments: message.has_attachments === 1,
  });
  return !actions.some((action) => action.type === "trash" || (action.type === "move" && (
    ctx?.excludedFolderPaths
      ? ctx.excludedFolderPaths.has(action.folderPath)
      : Boolean(q.get(
        "SELECT id FROM folders WHERE account_id = ? AND path = ? AND role IN ('spam','trash','sent','drafts')",
        message.account_id, action.folderPath,
      ))
  )));
}

/** Called inside the ingest transaction. Matching/body fetching happen later, after commit. */
export function enqueueConnectorIngest(q: Sql, messageRowId: number, now: number, ctx?: ConnectorEvalContext): void {
  if (!ctx && !hasActiveConnectors(q)) return;
  if (!connectorEligible(q, messageRowId, ctx)) return;
  q.run(`INSERT INTO connector_deliveries (connection_id, message_id, message_row_id, created_at, next_attempt)
    SELECT c.id, ${DELIVERY_ID}, m.id, ?, ? FROM connector_connections c CROSS JOIN messages m
    WHERE m.id = ? AND c.status IN ('active','needs_approval')
    ON CONFLICT (connection_id, message_id) DO UPDATE SET message_row_id = excluded.message_row_id
      WHERE connector_deliveries.state = 'pending'`, now, now, messageRowId);
}

export class ConnectorsRepo {
  constructor(protected q: Sql) {}

  listConnectors(): ConnectorConnection[] {
    return this.q.all<ConnectionRow>("SELECT * FROM connector_connections ORDER BY rowid").map(connection);
  }

  requireConnector(id: string): ConnectorConnection {
    const r = this.q.get<ConnectionRow>("SELECT * FROM connector_connections WHERE id = ?", id);
    if (!r) throw new FlintError("not_found", "That connected app no longer exists.");
    return connection(r);
  }

  insertConnector(id: string, url: string, manifest: ConnectorManifest, now: number): ConnectorConnection {
    this.q.run("INSERT INTO connector_connections (id, manifest_url, manifest_json, checked_at) VALUES (?,?,?,?)", id, url, JSON.stringify(manifest), now);
    return this.requireConnector(id);
  }

  setConnectorManifest(id: string, manifest: ConnectorManifest, approval: boolean, now: number): void {
    if (approval) this.q.run("UPDATE connector_connections SET status = 'needs_approval', pending_manifest_json = ?, checked_at = ? WHERE id = ?", JSON.stringify(manifest), now, id);
    else this.q.run("UPDATE connector_connections SET status = 'active', manifest_json = ?, pending_manifest_json = NULL, checked_at = ? WHERE id = ?", JSON.stringify(manifest), now, id);
  }

  connectorChecked(id: string, now: number): void {
    this.q.run("UPDATE connector_connections SET checked_at = ? WHERE id = ?", now, id);
  }

  stopConnector(id: string): void {
    this.q.run("UPDATE connector_connections SET status = 'stopped' WHERE id = ?", id);
  }

  deleteConnector(id: string): void {
    this.q.run("DELETE FROM connector_connections WHERE id = ?", id);
  }

  connectorEligible(id: number): boolean {
    return connectorEligible(this.q, id);
  }

  connectorHistory(since: number): number[] {
    const rows = this.q.all<{ id: number; account_id: string }>(`SELECT MIN(m.id) AS id, m.account_id FROM messages m WHERE m.date >= ? AND ${ELIGIBLE}
      GROUP BY ${DELIVERY_ID} ORDER BY MAX(m.date) DESC`, since);
    if (rows.length === 0) return [];
    const rulesRepo = new RulesRepo(this.q);
    const blocked = rulesRepo.blockedPatterns();
    const rulesByAccount = new Map<string, Rule[]>();
    const excludedByAccount = new Map<string, Set<string>>();
    const out: number[] = [];
    for (const r of rows) {
      let rules = rulesByAccount.get(r.account_id);
      if (!rules) { rules = rulesRepo.listRulesFor(r.account_id); rulesByAccount.set(r.account_id, rules); }
      let excluded = excludedByAccount.get(r.account_id);
      if (!excluded) {
        excluded = new Set(this.q.all<{ path: string }>(
          "SELECT path FROM folders WHERE account_id = ? AND role IN ('spam','trash','sent','drafts')", r.account_id,
        ).map((f) => f.path));
        excludedByAccount.set(r.account_id, excluded);
      }
      if (connectorEligible(this.q, r.id, { blocked, rules, excludedFolderPaths: excluded })) out.push(r.id);
    }
    return out;
  }

  backfillConnector(id: string, since: number, now: number): void {
    const ids = this.connectorHistory(since);
    if (ids.length === 0) return;
    tx(this.q.db, () => {
      for (const messageId of ids) {
        this.q.run(`INSERT INTO connector_deliveries (connection_id, message_id, message_row_id, created_at, next_attempt)
          SELECT ?, ${DELIVERY_ID}, m.id, ?, ? FROM messages m WHERE m.id = ?
          ON CONFLICT (connection_id, message_id) DO UPDATE SET state = 'pending', message_row_id = excluded.message_row_id,
            attempts = 0, first_attempt = NULL, created_at = excluded.created_at, next_attempt = excluded.next_attempt
          WHERE connector_deliveries.state = 'skipped'`, id, now, now, messageId);
      }
    });
  }

  nextConnectorJob(): number | null {
    const r = this.q.get<{ due: number | null }>(`SELECT MIN(due) AS due FROM (
      SELECT MIN(d.next_attempt) AS due FROM connector_deliveries d JOIN connector_connections c ON c.id = d.connection_id
        WHERE d.state = 'pending' AND c.status = 'active'
      UNION ALL SELECT MIN(checked_at + ?) AS due FROM connector_connections WHERE status <> 'stopped')`, CONNECTOR_DAY);
    return r?.due ?? null;
  }

  connectorsToCheck(now: number): ConnectorConnection[] {
    return this.q.all<ConnectionRow>("SELECT * FROM connector_connections WHERE status <> 'stopped' AND checked_at <= ?", now - CONNECTOR_DAY).map(connection);
  }

  dueConnectorDeliveries(now: number): ConnectorDelivery[] {
    return this.q.all<ConnectorDelivery>(`SELECT d.* FROM connector_deliveries d JOIN connector_connections c ON c.id = d.connection_id
      WHERE d.state = 'pending' AND c.status = 'active' AND d.next_attempt <= ? ORDER BY d.next_attempt LIMIT 25`, now);
  }

  finishConnectorDelivery(d: ConnectorDelivery, state: "delivered" | "failed" | "skipped", now: number): void {
    const { changes } = this.q.run("UPDATE connector_deliveries SET state = ? WHERE connection_id = ? AND message_id = ? AND state = 'pending'", state, d.connection_id, d.message_id);
    if (state === "delivered" && changes) this.q.run("UPDATE connector_connections SET last_delivery = ?, delivered_count = delivered_count + 1 WHERE id = ?", now, d.connection_id);
  }

  /** The retry window starts when work begins, not while a new request waits for consent. */
  beginConnectorDelivery(d: ConnectorDelivery, now: number): void {
    if (d.first_attempt !== null) return;
    this.q.run("UPDATE connector_deliveries SET first_attempt = ? WHERE connection_id = ? AND message_id = ? AND first_attempt IS NULL", now, d.connection_id, d.message_id);
    d.first_attempt = now;
  }

  retryConnectorDelivery(d: ConnectorDelivery, now: number, retryAfterMs = 0): void {
    const deadline = (d.first_attempt ?? d.created_at) + CONNECTOR_DAY;
    if (now >= deadline) { this.finishConnectorDelivery(d, "failed", now); return; }
    const delay = Math.min(3_600_000, Math.max(retryAfterMs, 5_000 * 2 ** Math.min(d.attempts, 10)));
    const next = Math.min(deadline, now + delay);
    this.q.run("UPDATE connector_deliveries SET attempts = attempts + 1, next_attempt = ? WHERE connection_id = ? AND message_id = ? AND state = 'pending'", next, d.connection_id, d.message_id);
  }
}
