import { sessionStateTone } from "@shared/session-state";
import type { SessionStateFields, SessionStateTone } from "@shared/session-state";

import { formatPaste } from "./paste";

// Allow-list: in any other state Enter could confirm a highlighted permission prompt.
const ENTER_TONES: ReadonlySet<SessionStateTone> = new Set(["working", "idle", "done"]);

export function mayPressEnter(s: SessionStateFields | null, streamDown: boolean): boolean {
  return !streamDown && ENTER_TONES.has(sessionStateTone(s));
}

export function encodeMessage(text: string, pressEnter: boolean): Uint8Array<ArrayBuffer> {
  const paste = formatPaste(text);
  if (!pressEnter) return paste;
  const bytes = new Uint8Array(paste.length + 1);
  bytes.set(paste);
  bytes[paste.length] = 0x0d;
  return bytes;
}
