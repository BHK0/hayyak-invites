// The app's synced copy (src/backend/syncFeed.ts) against a fake Convex client: it merges deltas, moves
// its cursor after a full load, starts over when the account's scope changes, and coalesces bursts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncFeed, type Delta } from "../../src/backend/syncFeed";

type Row = { _id: string; v: number };

/** One fake subscription per watchQuery call; the test answers them. */
function fakeClient() {
  const subs: Array<{ args: Record<string, unknown>; value: Delta<Row> | undefined; listeners: Set<() => void>; active: boolean }> = [];
  const client = {
    url: "https://fake.convex.cloud",
    watchQuery: (_q: unknown, args: Record<string, unknown>) => {
      const sub = { args, value: undefined as Delta<Row> | undefined, listeners: new Set<() => void>(), active: false };
      subs.push(sub);
      return {
        localQueryResult: () => sub.value,
        onUpdate: (cb: () => void) => {
          sub.listeners.add(cb);
          sub.active = true;
          return () => {
            sub.listeners.delete(cb);
            sub.active = false;
          };
        },
      };
    },
  };
  const answer = (d: Delta<Row>) => {
    const sub = subs.filter((s) => s.active).at(-1)!;
    sub.value = d;
    for (const l of [...sub.listeners]) l();
  };
  const active = () => subs.filter((s) => s.active);
  return { client, subs, answer, active };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("synced copy", () => {
  it("full load, then deltas; the cursor moves forward after the full answer", () => {
    const f = fakeClient();
    const feed = new SyncFeed<Row>(f.client as never, {} as never, {}, null);
    const seen: Array<Row[] | undefined> = [];
    const unsub = feed.subscribe(() => seen.push(feed.getSnapshot()));
    expect(f.subs[0].args).toEqual({ since: undefined });
    f.answer({ full: true, rows: [{ _id: "a", v: 1 }, { _id: "b", v: 1 }], gone: [], cursor: 100 });
    expect(feed.getSnapshot()).toEqual([{ _id: "a", v: 1 }, { _id: "b", v: 1 }]);
    // moved to a delta subscription from the full answer's cursor
    expect(f.active().map((s) => s.args)).toEqual([{ since: 100 }]);
    f.answer({ full: false, rows: [], gone: [], cursor: 100 });
    vi.advanceTimersByTime(5000);
    f.answer({ full: false, rows: [{ _id: "a", v: 2 }], gone: ["b"], cursor: 105 });
    expect(feed.getSnapshot()).toEqual([{ _id: "a", v: 2 }]);
    unsub();
    expect(f.active()).toEqual([]);
  });

  it("a second change within the gap pauses the subscription; it comes back from the newest cursor", () => {
    const f = fakeClient();
    const feed = new SyncFeed<Row>(f.client as never, {} as never, {}, null);
    feed.subscribe(() => {});
    f.answer({ full: true, rows: [{ _id: "a", v: 1 }], gone: [], cursor: 100 });
    f.answer({ full: false, rows: [{ _id: "a", v: 2 }], gone: [], cursor: 101 });
    f.answer({ full: false, rows: [{ _id: "a", v: 3 }], gone: [], cursor: 102 });
    expect(f.active()).toEqual([]); // paused
    expect(feed.getSnapshot()).toEqual([{ _id: "a", v: 3 }]);
    vi.advanceTimersByTime(3000);
    expect(f.active().map((s) => s.args)).toEqual([{ since: 102 }]);
  });

  it("starts over with a full load when the scope key changes", () => {
    const f = fakeClient();
    const feed = new SyncFeed<Row>(f.client as never, {} as never, {}, null);
    feed.subscribe(() => {});
    f.answer({ full: true, rows: [{ _id: "a", v: 1 }], gone: [], cursor: 100, key: "owner:1" });
    f.answer({ full: false, rows: [], gone: [], cursor: 100, key: "owner:2" });
    expect(f.active().map((s) => s.args)).toEqual([{ since: undefined }]);
    f.answer({ full: true, rows: [{ _id: "z", v: 1 }], gone: [], cursor: 200, key: "owner:2" });
    expect(feed.getSnapshot()).toEqual([{ _id: "z", v: 1 }]);
  });

  it("many changed rows move the cursor forward", () => {
    const f = fakeClient();
    const feed = new SyncFeed<Row>(f.client as never, {} as never, {}, null);
    feed.subscribe(() => {});
    f.answer({ full: true, rows: [], gone: [], cursor: 100 });
    const rows = Array.from({ length: 25 }, (_, i) => ({ _id: `r${i}`, v: 1 }));
    f.answer({ full: false, rows, gone: [], cursor: 150 });
    expect(f.active().map((s) => s.args)).toEqual([{ since: 150 }]);
    expect(feed.getSnapshot()).toHaveLength(25);
  });

  it("rows sent again unchanged (just before a fresh cursor) are no change: no pause, no new cursor", () => {
    const f = fakeClient();
    const feed = new SyncFeed<Row>(f.client as never, {} as never, {}, null);
    let renders = 0;
    feed.subscribe(() => renders++);
    f.answer({ full: true, rows: [{ _id: "a", v: 1 }], gone: [], cursor: 100 });
    const rows = Array.from({ length: 8 }, (_, i) => ({ _id: `r${i}`, v: 1 }));
    f.answer({ full: false, rows, gone: [], cursor: 150 });
    expect(f.active().map((s) => s.args)).toEqual([{ since: 150 }]);
    const before = renders;
    // the fresh subscription's first answer repeats the same rows (still inside the server's margin)
    f.answer({ full: false, rows, gone: [], cursor: 151 });
    f.answer({ full: false, rows, gone: [], cursor: 152 });
    expect(f.active().map((s) => s.args)).toEqual([{ since: 150 }]);
    expect(renders).toBe(before);
    // a real change among them is applied
    f.answer({ full: false, rows: [...rows.slice(1), { _id: "r0", v: 2 }], gone: [], cursor: 153 });
    expect(feed.getSnapshot()!.find((r) => r._id === "r0")).toEqual({ _id: "r0", v: 2 });
  });
});
