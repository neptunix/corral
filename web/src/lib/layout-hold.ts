import { createContext, useContext, useEffect } from "react";

export const LayoutHoldContext = createContext<() => () => void>(() => () => undefined);

/** Keeps Root from swapping layouts while the caller is mounted. */
export function useHoldLayout(): void {
  const hold = useContext(LayoutHoldContext);
  useEffect(() => hold(), [hold]);
}
