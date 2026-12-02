import { describe, expect, it, vi } from "vitest";

import { createCoalescingSender } from "../server/sse-sender.ts";

interface Gate { readonly resolve: () => void; readonly reject: () => void }

function harness() {
  const written: number[] = [];
  const gates: Gate[] = [];
  const write = (v: number): Promise<void> => {
    written.push(v);
    return new Promise<void>((resolve, reject) => { gates.push({ resolve, reject: () => { reject(new Error("closed")); } }); });
  };
  const onFail = vi.fn();
  let current = 0;
  const sender = createCoalescingSender(write, () => current, onFail);
  return { written, gates, onFail, sender, setLatest: (n: number) => { current = n; } };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

describe("createCoalescingSender", () => {
  it("writes immediately when idle", () => {
    const h = harness();
    h.sender.send(1);
    expect(h.written).toEqual([1]);
  });

  it("two sends during one in-flight write produce exactly one more write carrying latest()", async () => {
    const h = harness();
    h.sender.send(1);
    h.setLatest(3);
    h.sender.send(2);
    h.sender.send(3);
    expect(h.written).toEqual([1]);
    h.gates[0]?.resolve();
    await flush();
    expect(h.written).toEqual([1, 3]);
    h.gates[1]?.resolve();
    await flush();
    expect(h.written).toEqual([1, 3]);
  });

  it("a send after the write completed with nothing pending writes directly", async () => {
    const h = harness();
    h.sender.send(1);
    h.gates[0]?.resolve();
    await flush();
    expect(h.written).toEqual([1]);
    h.sender.send(2);
    expect(h.written).toEqual([1, 2]);
  });

  it("a failed write stops all writes and calls onFail once", async () => {
    const h = harness();
    h.sender.send(1);
    h.sender.send(2);
    h.gates[0]?.reject();
    await flush();
    h.sender.send(3);
    expect(h.written).toEqual([1]);
    expect(h.onFail).toHaveBeenCalledTimes(1);
  });

  it("a write that throws synchronously counts as a failure", () => {
    const onFail = vi.fn();
    const sender = createCoalescingSender<number>(() => { throw new Error("bad payload"); }, () => 0, onFail);
    sender.send(1);
    sender.send(2);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it("close() stops writes, including the pending one", async () => {
    const h = harness();
    h.sender.send(1);
    h.sender.send(2);
    h.sender.close();
    h.gates[0]?.resolve();
    await flush();
    h.sender.send(3);
    expect(h.written).toEqual([1]);
  });

  it("a write failing after close() does not call onFail", async () => {
    const h = harness();
    h.sender.send(1);
    h.sender.close();
    h.gates[0]?.reject();
    await flush();
    expect(h.onFail).not.toHaveBeenCalled();
  });
});
