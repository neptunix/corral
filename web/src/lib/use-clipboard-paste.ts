import { useState } from "react";

import { formatPaste } from "./paste";

interface ClipboardPaste {
  readonly read: () => Promise<void>;
  readonly inject: (text: string) => void;
  /** The clipboard could not be read, so ask for it to be pasted into a real field. */
  readonly prompting: boolean;
  readonly close: () => void;
}

/** The key bar's paste button: iOS offers no paste menu over the terminal. */
export function useClipboardPaste(
  send: (bytes: Uint8Array) => boolean,
  isLive: () => boolean,
  onError: (message: string | null) => void,
): ClipboardPaste {
  const [prompting, setPrompting] = useState(false);

  // Bracketed like a real paste, so a multi-line clipboard is not a run of Enters.
  function inject(text: string): void {
    if (text === "") return;
    onError(null);
    send(formatPaste(text));
  }

  async function read(): Promise<void> {
    if (!isLive()) { onError("session is not live — try again"); return; }
    try {
      // The throw is the availability check: Firefox refuses, an insecure origin has no clipboard API.
      inject(await navigator.clipboard.readText());
    } catch {
      setPrompting(true);
    }
  }

  return { read, inject, prompting, close: () => { setPrompting(false); } };
}
