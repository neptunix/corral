export interface SendCaller {
  readonly env: string;
  readonly account: string | null;
  /** A socket path means nothing on another machine. */
  readonly local: boolean;
}

export interface SendTarget {
  readonly env: string;
  readonly account: string | null;
  readonly messagingSocket?: string | null | undefined;
}

/** The SendMessage address of a session in another environment or account, whose name does not resolve there. */
export function sendToAddress(caller: SendCaller, target: SendTarget): string | undefined {
  const socket = target.messagingSocket ?? null;
  if (!caller.local || socket === null) return undefined;
  const otherAccount = caller.account !== null && target.account !== null && caller.account !== target.account;
  return target.env !== caller.env || otherAccount ? `uds:${socket}` : undefined;
}
