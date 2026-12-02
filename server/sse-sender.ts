export interface CoalescingSender<T> {
  send(v: T): void;
  close(): void;
}

export function createCoalescingSender<T>(
  write: (v: T) => Promise<void>,
  latest: () => T,
  onFail: () => void,
): CoalescingSender<T> {
  let writing = false;
  let pending = false;
  let dead = false;

  const fail = (): void => {
    writing = false;
    if (dead) return;
    dead = true;
    onFail();
  };
  const run = (v: T): void => {
    writing = true;
    let inFlight: Promise<void>;
    try { inFlight = write(v); } catch { fail(); return; }
    inFlight.then(() => {
      writing = false;
      if (dead || !pending) return;
      pending = false;
      run(latest());
    }, fail);
  };

  return {
    send(v) {
      if (dead) return;
      // A frame arriving mid-write is not dropped: one trailing write carries the newest state.
      if (writing) { pending = true; return; }
      run(v);
    },
    close() { dead = true; },
  };
}
