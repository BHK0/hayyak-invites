// The app's own copy of a synced list (convex/sync.ts): loaded once, then kept up to date by asking only
// for the rows changed since its cursor. Shared by every component that shows the list, and (for the
// guest list and the inbox) kept in localStorage so opening the app again fetches only what changed
// meanwhile. Cleared on sign-out.
import { useMemo, useSyncExternalStore } from "react";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";

export type Delta<R> = { full: boolean; rows: R[]; gone: string[]; cursor: number; key?: string };

/**
 * After this many changed rows (or this long), the subscription moves its cursor forward. Every run reads
 * every row changed since the cursor, so a cursor left behind during a burst re-reads the same rows again
 * and again: it moves early.
 */
const ADVANCE_ROWS = 5;
const ADVANCE_MS = 2 * 60_000;
/** Updates closer together than this are coalesced: one server run per gap while a burst lasts. */
const GAP_MS = 3000;
const STORAGE_PREFIX = "hayyak-sync:v1:";

type SyncQuery = FunctionReference<"query", "public", Record<string, unknown>, Delta<{ _id: string }>>;

export class SyncFeed<R extends { _id: string }> {
  private rows = new Map<string, R>();
  private cursor: number | undefined;
  private key: string | undefined;
  private snapshot: R[] | undefined;
  private failure: { error: unknown } | undefined;
  private listeners = new Set<() => void>();
  private stopWatch: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private watchingSince = 0;

  constructor(
    private client: ConvexReactClient,
    private query: SyncQuery,
    private args: Record<string, unknown>,
    private storageKey: string | null,
  ) {
    this.restore();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.watch(this.cursor);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.halt();
    };
  };

  getSnapshot = () => {
    if (this.failure) throw this.failure.error;
    return this.snapshot;
  };

  private emit() {
    this.snapshot = [...this.rows.values()];
    for (const l of this.listeners) l();
  }

  private halt() {
    this.stopWatch?.();
    this.stopWatch = undefined;
    clearTimeout(this.timer);
  }

  private watch(since: number | undefined) {
    this.halt();
    this.watchingSince = Date.now();
    const w = this.client.watchQuery(this.query, { ...this.args, since } as never);
    let lastAt = -Infinity;
    const onUpdate = () => {
      let value: Delta<R> | undefined;
      try {
        value = w.localQueryResult() as Delta<R> | undefined;
      } catch (error) {
        this.failure = { error };
        for (const l of this.listeners) l();
        return;
      }
      if (value === undefined) return;
      this.failure = undefined;
      if (!value.full && this.key !== undefined && value.key !== this.key) {
        // What this account may see changed: start over.
        this.rows.clear();
        this.cursor = undefined;
        this.key = undefined;
        this.watch(undefined);
        return;
      }
      const changed = this.apply(value);
      const now = Date.now();
      const many = value.rows.length + value.gone.length > ADVANCE_ROWS;
      // Only an answer that brought something new moves the cursor (the rows just before a fresh cursor
      // come back unchanged, and must not move it again).
      if (value.full || (changed && (many || now - this.watchingSince > ADVANCE_MS))) {
        // Move the cursor: the next answers hold only what changes from here on.
        this.watch(value.cursor);
        return;
      }
      if (changed && now - lastAt < GAP_MS) {
        // A burst: let go, and look again once the gap is over.
        this.halt();
        this.timer = setTimeout(() => this.watch(this.cursor), GAP_MS);
        return;
      }
      if (changed) lastAt = now;
    };
    this.stopWatch = w.onUpdate(onUpdate);
    onUpdate();
  }

  /**
   * Merge an answer into the copy; true when anything shown changed. A row the copy already holds as it is
   * (the server sends again what changed just before the cursor) is no change.
   */
  private apply(d: Delta<R>): boolean {
    const first = this.snapshot === undefined;
    let changed = first || d.full;
    if (d.full) this.rows = new Map(d.rows.map((r) => [r._id, r]));
    else {
      for (const r of d.rows) {
        const had = this.rows.get(r._id);
        if (had && JSON.stringify(had) === JSON.stringify(r)) continue;
        this.rows.set(r._id, r);
        changed = true;
      }
      for (const id of d.gone) if (this.rows.delete(id)) changed = true;
    }
    this.cursor = d.cursor;
    this.key = d.key;
    if (changed) {
      this.emit();
      this.save();
    }
    return changed;
  }

  private restore() {
    if (!this.storageKey) return;
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const s = JSON.parse(raw) as { cursor: number; key?: string; rows: R[] };
      this.rows = new Map(s.rows.map((r) => [r._id, r]));
      this.cursor = s.cursor;
      this.key = s.key;
      this.snapshot = [...this.rows.values()];
    } catch {
      // a broken copy is simply reloaded
    }
  }

  private save() {
    if (!this.storageKey) return;
    clearTimeout(this.saveTimer);
    const key = this.storageKey;
    this.saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(key, JSON.stringify({ cursor: this.cursor, key: this.key, rows: [...this.rows.values()] }));
      } catch {
        // storage full or unavailable: the copy still lives in memory
      }
    }, 1000);
  }

  dispose() {
    this.halt();
    clearTimeout(this.saveTimer);
  }
}

const feeds = new Map<string, SyncFeed<{ _id: string }>>();

/** Sign-out: forget every copy, in memory and in localStorage. */
export function clearSyncedCopies() {
  for (const f of feeds.values()) f.dispose();
  feeds.clear();
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(STORAGE_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // no storage: nothing kept
  }
}

const noSubscribe = () => () => {};
const nothing = () => undefined;

/**
 * The synced rows of `query` for `args` (undefined while loading, or with args "skip"). `owner` scopes
 * the copy to the signed-in account; `persist` keeps it in localStorage between visits.
 */
export function useSyncedRows<R extends { _id: string }>(
  client: ConvexReactClient,
  query: FunctionReference<"query">,
  args: Record<string, unknown> | "skip",
  owner: string | null,
  persist: boolean,
): R[] | undefined {
  const name = getFunctionName(query);
  const id = owner && args !== "skip" ? `${owner}|${name}|${JSON.stringify(args)}` : null;
  const feed = useMemo(() => {
    if (!id || args === "skip") return null;
    let f = feeds.get(id);
    if (!f) {
      const deployment = client.url;
      f = new SyncFeed(client, query as SyncQuery, args, persist ? `${STORAGE_PREFIX}${deployment}|${id}` : null);
      feeds.set(id, f);
    }
    return f as unknown as SyncFeed<R>;
    // id stands for query + args + owner
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, id, persist]);
  return useSyncExternalStore(feed ? feed.subscribe : noSubscribe, feed ? feed.getSnapshot : nothing);
}
