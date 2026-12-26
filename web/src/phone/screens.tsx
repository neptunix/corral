import type { JSX } from "react";

// The delay hides the instant between switching streams and the first frame.
export const STALE = "transition-opacity data-[stale=true]:opacity-60 data-[stale=true]:delay-500";

// A stand-in until the New screen lands.
export function NewScreen(): JSX.Element {
  return <p className="p-4 text-muted-foreground">Starting a session from the phone is not available yet.</p>;
}
