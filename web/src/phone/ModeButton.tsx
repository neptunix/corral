import type { JSX } from "react";

export type InputMode = "message" | "direct";

interface Props {
  readonly to: InputMode;
  readonly onSwitch: () => void;
  readonly className: string;
}

export function ModeButton({ to, onSwitch, className }: Props): JSX.Element {
  return (
    <button type="button" aria-label={to === "direct" ? "Type directly" : "Write a message"}
            // Keeps the keyboard where it is until the switch moves it.
            onMouseDown={(e) => { e.preventDefault(); }} onClick={onSwitch}
            className={`flex items-center justify-center text-primary touch-manipulation ${className}`}>
      <svg className="h-5 w-6" viewBox={to === "direct" ? "0 0 28 20" : "0 0 24 22"} fill="none" stroke="currentColor"
           strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {to === "direct" ? (
          <>
            <rect x="1" y="1" width="26" height="18" rx="3.5" />
            <path d="M6 6.5h.01M10 6.5h.01M14 6.5h.01M18 6.5h.01M22 6.5h.01M6 10.5h.01M10 10.5h.01M14 10.5h.01M18 10.5h.01M22 10.5h.01M9 14.5h10" />
          </>
        ) : (
          <path d="M4 2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM7 7h10M7 11h6" />
        )}
      </svg>
    </button>
  );
}
