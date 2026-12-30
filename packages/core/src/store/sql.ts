import type { SQLInputValue, StatementSync } from "node:sqlite";
import type { Db } from "../db/open";

export type Param = SQLInputValue | boolean | undefined;

const normalize = (p: Param): SQLInputValue => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p);

const MAX_STMT_CACHE = 500;

/** Thin typed wrapper over node:sqlite with an LRU prepared-statement cache. The only place raw statements are executed. */
export class Sql {
  private cache = new Map<string, StatementSync>();
  constructor(readonly db: Db) {}

  #stmt(sql: string): StatementSync {
    const hit = this.cache.get(sql);
    if (hit) {
      this.cache.delete(sql);
      this.cache.set(sql, hit);
      return hit;
    }
    if (this.cache.size >= MAX_STMT_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    const s = this.db.prepare(sql);
    this.cache.set(sql, s);
    return s;
  }

  all<T>(sql: string, ...params: Param[]): T[] {
    return this.#stmt(sql).all(...params.map(normalize)) as T[];
  }

  get<T>(sql: string, ...params: Param[]): T | undefined {
    return this.#stmt(sql).get(...params.map(normalize)) as T | undefined;
  }

  run(sql: string, ...params: Param[]): { changes: number; lastInsertRowid: number } {
    const r = this.#stmt(sql).run(...params.map(normalize));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** "?,?,?" for an IN list. */
  static marks(n: number): string {
    return Array.from({ length: n }, () => "?").join(",");
  }
}

/** Splits a long list so IN (...) stays under SQLite's variable limit. */
export function chunks<T>(items: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value === "") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export const bool = (v: unknown): boolean => v === 1 || v === true;

/**
 * Predicate for all-accounts views: leaves out accounts the user turned off for the unified inbox.
 * `col` is the account id column of the query. Queries for one account never use it.
 */
export const inUnified = (col: string): string => `${col} NOT IN (SELECT id FROM accounts WHERE show_in_unified = 0)`;

const ownerSql = new WeakMap<object, Sql>();

/** Registers an owner's Sql instance so helper modules (e.g. aiSearch) share its prepared-statement cache. */
export function registerSql(owner: object, q: Sql): void {
  ownerSql.set(owner, q);
}

/** Returns the shared Sql instance for an owner, creating one on demand if unregistered. */
export function sqlFor(owner: object, db: Db): Sql {
  let q = ownerSql.get(owner);
  if (!q) {
    q = new Sql(db);
    ownerSql.set(owner, q);
  }
  return q;
}
