import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 639px), (pointer: coarse) and (max-height: 500px)";

const supported = (): boolean => typeof window.matchMedia === "function";

function subscribe(onChange: () => void): () => void {
  if (!supported()) return () => undefined;
  const list = window.matchMedia(QUERY);
  list.addEventListener("change", onChange);
  return () => { list.removeEventListener("change", onChange); };
}

const matches = (): boolean => supported() && window.matchMedia(QUERY).matches;

export function usePhoneLayout(): boolean {
  return useSyncExternalStore(subscribe, matches);
}
