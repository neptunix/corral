import { defaultColumnId, type Column } from "@shared/board-schema";
import { z } from "zod";

const KEY = "corral.phone.column";
const StoredSchema = z.record(z.string());

export function pickColumn(columns: readonly Column[], remembered: string | null): string | null {
  return columns.find((c) => c.id === remembered)?.id
    ?? columns.find((c) => c.type === "in-progress")?.id
    ?? defaultColumnId(columns)
    ?? null;
}

function read(): Record<string, string> {
  try {
    const parsed = StoredSchema.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? "{}"));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function readColumn(boardId: string): string | null {
  return read()[boardId] ?? null;
}

export function rememberColumn(boardId: string, columnId: string): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...read(), [boardId]: columnId }));
  } catch {
    // Denied storage only loses the memory.
  }
}
