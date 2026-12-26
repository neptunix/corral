import { z } from "zod";

const FORM_KEY = "corral.phone.new";
const BOARD_KEY = "corral.phone.new-board";

const NewFormSchema = z.object({
  title: z.string(),
  description: z.string(),
  boardId: z.string().nullable(),
  createdTaskId: z.string().nullable(),
  // What the card holds, so a retry writes only what was edited here.
  saved: z.object({ title: z.string(), description: z.string() }).nullable(),
  // A start command picked by hand, for one board; "" is "No command".
  command: z.object({ boardId: z.string(), choice: z.string() }).nullable(),
  // The request whose reply has not come.
  pending: z.enum(["create", "spawn"]).nullable(),
});

export type NewForm = Readonly<z.infer<typeof NewFormSchema>>;

export const EMPTY_NEW_FORM: NewForm = {
  title: "", description: "", boardId: null, createdTaskId: null, saved: null, command: null, pending: null,
};

// Storage may be denied or hold anything; either only loses the memory.
export function readNewForm(): NewForm {
  try {
    const parsed = NewFormSchema.safeParse(JSON.parse(window.sessionStorage.getItem(FORM_KEY) ?? "null"));
    return parsed.success ? parsed.data : EMPTY_NEW_FORM;
  } catch {
    return EMPTY_NEW_FORM;
  }
}

export function writeNewForm(form: NewForm): void {
  try {
    window.sessionStorage.setItem(FORM_KEY, JSON.stringify(form));
  } catch {
    // Denied or full.
  }
}

export function clearNewForm(): void {
  try {
    window.sessionStorage.removeItem(FORM_KEY);
  } catch {
    // Denied.
  }
}

export function readNewBoard(): string | null {
  try {
    return window.localStorage.getItem(BOARD_KEY);
  } catch {
    return null;
  }
}

export function rememberNewBoard(boardId: string): void {
  try {
    window.localStorage.setItem(BOARD_KEY, boardId);
  } catch {
    // Denied or full.
  }
}
