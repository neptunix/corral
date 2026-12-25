// herdr reports a resumed session's uuid only a poll or two later; a second resume in that gap would put two panes on one transcript.
export const RESUME_HOLD_MS = 120_000;

export interface ResumeGuard {
  /** False when the key is already held. */
  claim(envId: string, sessionId: string): boolean;
  isHeld(envId: string, sessionId: string): boolean;
  release(envId: string, sessionId: string): void;
}

export function createResumeGuard(nowFn: () => number = Date.now): ResumeGuard {
  // "<envId>:<sessionId>" → claim time. Bounded by fleet size, so no pruning.
  const claimedAt = new Map<string, number>();
  const isHeld = (envId: string, sessionId: string): boolean => {
    const at = claimedAt.get(`${envId}:${sessionId}`);
    return at !== undefined && nowFn() - at < RESUME_HOLD_MS;
  };
  return {
    isHeld,
    claim(envId, sessionId) {
      if (isHeld(envId, sessionId)) return false;
      claimedAt.set(`${envId}:${sessionId}`, nowFn());
      return true;
    },
    release(envId, sessionId) {
      claimedAt.delete(`${envId}:${sessionId}`);
    },
  };
}
