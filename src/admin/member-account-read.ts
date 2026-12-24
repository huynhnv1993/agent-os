/** GramJS can keep waiting after an abort. Bound the underlying calls separately
 * from the time the admin queue waits before trying the Bot API. */
export class MemberAccountReads {
  private active = 0;

  async run<T>(read: (signal: AbortSignal) => Promise<T>, parent: AbortSignal, hasFallback: boolean): Promise<T> {
    parent.throwIfAborted();
    if (this.active >= 4) throw new Error("Member account source busy");
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), hasFallback ? 3500 : 10000);
    const signal = AbortSignal.any([parent, budget.signal]);
    this.active++;
    try {
      return await new Promise<T>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        // Only the actual RPC settling may free an account slot. Late results
        // cannot overwrite the result of a fallback or enter the reader cache.
        const lookup = async () => {
          try { return await read(signal); }
          finally { this.active--; }
        };
        void lookup().then(resolve, reject);
      });
    } finally { clearTimeout(timer); }
  }
}
