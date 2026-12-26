import { useEffect, useState } from "react";

import { readDraft, writeDraft } from "../lib/message-draft";

/** The unsent message, stored once the session id (and so the key) is known. */
export function useDraft(key: string | null): readonly [string, (text: string) => void] {
  const [held, setHeld] = useState(() => ({ key, text: readDraft(key) }));
  // A key that goes missing for a while keeps the last one.
  if (key !== null && key !== held.key) setHeld({ key, text: held.text === "" ? readDraft(key) : held.text });
  useEffect(() => { writeDraft(held.key, held.text); }, [held]);
  return [held.text, (text) => { setHeld((h) => ({ ...h, text })); }];
}
