// A D1Database stand-in on Node's built-in SQLite, enough for the Worker's own queries: prepare,
// bind, first, all, run, raw and batch (one transaction). Lets tests run the real API and
// migrations against a real database.
import { DatabaseSync, type StatementSync } from "node:sqlite";

type Value = null | number | bigint | string | Uint8Array;

function toSql(v: unknown): Value {
  if (v === undefined) throw new Error("D1_TYPE_ERROR: undefined can't be bound");
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as Value;
}

class Stmt {
  private db: Shim;
  readonly sql: string;
  private params: Value[];
  constructor(db: Shim, sql: string, params: Value[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...values: unknown[]) {
    return new Stmt(this.db, this.sql, values.map(toSql));
  }
  /** Runs the statement: its rows (if it returns any) and how many rows it changed. */
  exec(): { results: Record<string, unknown>[]; changes: number } {
    const st: StatementSync = this.db.sqlite.prepare(this.sql);
    if (st.columns().length) {
      const results = st.all(...this.params) as Record<string, unknown>[];
      const changes = Number((this.db.sqlite.prepare("SELECT changes() AS c").get() as { c: number }).c);
      return { results, changes: /^\s*(insert|update|delete|replace)/i.test(this.sql) ? changes : 0 };
    }
    const r = st.run(...this.params);
    return { results: [], changes: Number(r.changes) };
  }
  async first<T>(col?: string): Promise<T | null> {
    const row = this.exec().results[0];
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }
  async all<T>() {
    const { results, changes } = this.exec();
    return { results: results as T[], success: true, meta: { changes } };
  }
  async run() {
    return this.all();
  }
  async raw<T>() {
    return this.exec().results.map((r) => Object.values(r)) as T[];
  }
}

export class Shim {
  readonly sqlite = new DatabaseSync(":memory:");
  prepare(sql: string) {
    return new Stmt(this, sql);
  }
  async batch(stmts: Stmt[]) {
    this.sqlite.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        const { results, changes } = s.exec();
        return { results, success: true, meta: { changes } };
      });
      this.sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
  async exec(sql: string) {
    this.sqlite.exec(sql);
    return { count: 0, duration: 0 };
  }
  /** Synchronous helper for tests. */
  rows(sql: string, ...params: Value[]) {
    return this.sqlite.prepare(sql).all(...params) as Record<string, unknown>[];
  }
}

export function d1() {
  const shim = new Shim();
  return { shim, db: shim as unknown as D1Database };
}

/** An ExecutionContext that keeps waitUntil promises so a test can wait for them. */
export function ctx() {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
    settle: () => Promise.allSettled(pending.splice(0)),
  };
}
