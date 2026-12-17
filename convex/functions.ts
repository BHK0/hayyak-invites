// Mutation builders for every module: the same as the generated ones, except that each write to a
// SYNCED table stamps the row with `syncAt` (and a delete leaves a tombstone). The app keeps its own
// copy of those tables and asks only for what changed since its last look (sync.ts), instead of
// re-reading every row whenever one of them moves.
//
// Rule (tests/sourceRules.test.ts): mutations and internalMutations are built from this file, never
// from ./_generated/server directly, so no write can skip the stamp.
import type { GenericId } from "convex/values";
import {
  internalMutation as rawInternalMutation,
  mutation as rawMutation,
  type DatabaseWriter,
  type MutationCtx,
} from "./_generated/server";
import type { TableNames } from "./_generated/dataModel";
import schema from "./schema";

export const SYNCED = ["guests", "conversations", "campaignRecipients"] as const;
export type SyncedTable = (typeof SYNCED)[number];

/** Which synced table an id belongs to (null for any other table). */
function syncedTableOf(db: DatabaseWriter, id: GenericId<TableNames>): SyncedTable | null {
  for (const t of SYNCED) if (db.normalizeId(t, id) !== null) return t;
  return null;
}

/** Tests only (tests/readBudget.test.ts): set globalThis.__dbReadMeter to see what each mutation reads. */
export type ReadMeter = (table: string, bytes: number) => void;
const readMeter = () => (globalThis as { __dbReadMeter?: ReadMeter }).__dbReadMeter;
const docBytes = (d: unknown) => (d == null ? 0 : JSON.stringify(d).length);

function meteredQuery(q: object, table: string, m: ReadMeter): object {
  return new Proxy(q, {
    get(target, prop) {
      const v = Reflect.get(target, prop) as unknown;
      if (typeof v !== "function") return v;
      const f = v as (...a: unknown[]) => unknown;
      if (prop === "collect" || prop === "take" || prop === "first" || prop === "unique") {
        return async (...a: unknown[]) => {
          const r = await f.apply(target, a);
          for (const d of Array.isArray(r) ? r : [r]) if (d) m(table, docBytes(d));
          return r;
        };
      }
      if (prop === "paginate") {
        return async (...a: unknown[]) => {
          const r = (await f.apply(target, a)) as { page: unknown[] };
          for (const d of r.page) m(table, docBytes(d));
          return r;
        };
      }
      if (prop === Symbol.asyncIterator) {
        return () => {
          const it = f.call(target) as AsyncIterator<unknown>;
          return {
            next: async () => {
              const x = await it.next();
              if (!x.done) m(table, docBytes(x.value));
              return x;
            },
            [Symbol.asyncIterator]() {
              return this;
            },
          };
        };
      }
      return (...a: unknown[]) => meteredQuery(f.apply(target, a) as object, table, m);
    },
  });
}

function tableOfId(db: DatabaseWriter, id: GenericId<TableNames>): string {
  for (const t of Object.keys(schema.tables)) if (db.normalizeId(t as TableNames, id) !== null) return t;
  return "?";
}

/** ctx.db with the stamp: insert/patch/replace on a synced table set syncAt; delete leaves a tombstone. */
export function stampingDb(db: DatabaseWriter): DatabaseWriter {
  const now = () => Date.now();
  // Convex accepts both (id, value) and (table, id, value).
  const split = (args: unknown[]) =>
    args.length === 3
      ? { id: args[1] as GenericId<TableNames>, value: args[2] as Record<string, unknown> }
      : { id: args[0] as GenericId<TableNames>, value: args[1] as Record<string, unknown> };
  const withValue = (args: unknown[], value: unknown) => (args.length === 3 ? [args[0], args[1], value] : [args[0], value]);
  const writes: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    insert: async (table, value) => {
      const v = (SYNCED as readonly string[]).includes(table as string) ? { ...(value as object), syncAt: now() } : value;
      return await (db.insert as (t: unknown, v: unknown) => Promise<unknown>)(table, v);
    },
    patch: async (...args) => {
      const { id, value } = split(args);
      const m = readMeter();
      if (m) m(`${tableOfId(db, id)}(patch)`, docBytes(await db.get(id)));
      const stamped = syncedTableOf(db, id) ? { ...value, syncAt: now() } : value;
      return await (db.patch as (...a: unknown[]) => Promise<void>)(...withValue(args, stamped));
    },
    replace: async (...args) => {
      const { id, value } = split(args);
      const stamped = syncedTableOf(db, id) ? { ...value, syncAt: now() } : value;
      return await (db.replace as (...a: unknown[]) => Promise<void>)(...withValue(args, stamped));
    },
    delete: async (...args) => {
      const id = (args.length === 2 ? args[1] : args[0]) as GenericId<TableNames>;
      const t = syncedTableOf(db, id);
      if (t) {
        const row = (await db.get(id)) as { campaignId?: GenericId<"campaigns">; phone?: string } | null;
        if (row) {
          await db.insert("syncTombstones", {
            table: t,
            docId: id as string,
            syncAt: now(),
            ...(t === "campaignRecipients" && row.campaignId ? { campaignId: row.campaignId } : {}),
            ...(t === "conversations" && row.phone ? { phone: row.phone } : {}),
          });
        }
      }
      return await (db.delete as (...a: unknown[]) => Promise<void>)(...args);
    },
  };
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in writes) return writes[prop];
      const m = readMeter();
      if (m && prop === "get") {
        return async (...a: unknown[]) => {
          const id = a[a.length - 1] as GenericId<TableNames>;
          const d = await (db.get as (...x: unknown[]) => Promise<unknown>)(...a);
          if (d) m(tableOfId(db, id), docBytes(d));
          return d;
        };
      }
      if (m && prop === "query") return (table: TableNames) => meteredQuery(db.query(table), table, m);
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

type Handler = (ctx: MutationCtx, args: unknown) => unknown;
type Def = Handler | { handler: Handler };

function withStamp(def: Def): Def {
  const run: Handler = typeof def === "function" ? def : def.handler;
  const handler: Handler = (ctx, args) => run({ ...ctx, db: stampingDb(ctx.db) }, args);
  return typeof def === "function" ? handler : { ...def, handler };
}

export const mutation = ((def: Def) => rawMutation(withStamp(def) as never)) as typeof rawMutation;
export const internalMutation = ((def: Def) => rawInternalMutation(withStamp(def) as never)) as typeof rawInternalMutation;
