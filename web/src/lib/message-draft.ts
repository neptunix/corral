import { z } from "zod";

const DraftSchema = z.string();

/** Null until the session id is known: a pane id alone could hand the draft to another session. */
export function draftKey(env: string, sessionId: string | null): string | null {
  return sessionId === null ? null : `corral.phone.draft.${JSON.stringify([env, sessionId])}`;
}

// Storage may be denied or hold anything; either only loses the draft.
export function readDraft(key: string | null): string {
  if (key === null) return "";
  try {
    const parsed = DraftSchema.safeParse(JSON.parse(window.sessionStorage.getItem(key) ?? "null"));
    return parsed.success ? parsed.data : "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string | null, text: string): void {
  if (key === null) return;
  try {
    if (text === "") window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(text));
  } catch {
    // Denied or full.
  }
}
