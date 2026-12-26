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

const BOARD_KEY = "corral.phone.board";

export function readBoard(): string | null {
  try {
    const parsed = z.string().safeParse(JSON.parse(window.localStorage.getItem(BOARD_KEY) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function rememberBoard(boardId: string): void {
  try {
    window.localStorage.setItem(BOARD_KEY, JSON.stringify(boardId));
  } catch {
    // Denied storage only loses the memory.
  }
}
