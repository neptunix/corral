import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { type GatewayConversation, NEW_CONVERSATION } from "../../shared/gateway-schema.ts";
import { UUID_RE } from "../herdr.ts";
import { findTranscriptLocal, lastRecord } from "../transcript.ts";

export interface ServerRef {
  readonly configDirs: readonly string[];
  readonly dir: string;
  readonly serverPid: number;
}
export type LiveConversation = GatewayConversation & { readonly pid: number };

export interface ConversationIo {
  /** `pid ppid` lines. */
  readonly processTable: () => Promise<string>;
  readonly readRecord: (file: string) => Promise<string>;
  readonly interrupt: (pid: number) => void;
  readonly readTranscript: (configDirs: readonly string[], sessionId: string) => Promise<string | null>;
}

const RecordSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
  name: z.string().nullish(),
  nameSource: z.string().nullish(),
  status: z.string().nullish(),
  bridgeSessionId: z.string().nullish(),
});
type ConversationRecord = z.infer<typeof RecordSchema>;

const CustomTitleSchema = z.object({ type: z.literal("custom-title"), customTitle: z.string() });

const BRIDGE_ID_RE = /^[A-Za-z0-9_-]+$/;

export const conversationIo: ConversationIo = {
  processTable: () => new Promise((resolve, reject) => {
    execFile("ps", ["-axo", "pid=,ppid="], { timeout: 5000, encoding: "utf8" as const }, (err, stdout) => {
      if (err) reject(new Error(err.message));
      else resolve(stdout);
    });
  }),
  readRecord: (file) => readFile(file, "utf8"),
  // SIGINT ends it normally, so the server archives it; after SIGTERM it is "failed" and stays.
  interrupt: (pid) => { process.kill(pid, "SIGINT"); },
  // Whole file: the last rename can be far above the tail.
  readTranscript: async (configDirs, sessionId) => {
    for (const configDir of configDirs) {
      const found = await findTranscriptLocal(configDir, sessionId);
      if (found !== null) return readFile(found.filePath, "utf8");
    }
    return null;
  },
};

function childrenOf(table: string, parent: number): number[] {
  return table.split("\n").flatMap((line) => {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    return pid !== undefined && ppid === parent ? [pid] : [];
  });
}

async function recordOf(ref: ServerRef, pid: number, io: ConversationIo): Promise<ConversationRecord | null> {
  for (const configDir of ref.configDirs) {
    try {
      const text = await io.readRecord(path.join(configDir, "sessions", `${String(pid)}.json`));
      const parsed = RecordSchema.safeParse(JSON.parse(text));
      if (parsed.success && parsed.data.cwd === ref.dir) return parsed.data;
    } catch {
      // absent or half-written: not this config dir's
    }
  }
  return null;
}

async function transcriptTitle(ref: ServerRef, sessionId: string, io: ConversationIo): Promise<string> {
  if (!UUID_RE.test(sessionId)) return "";
  try {
    const text = await io.readTranscript(ref.configDirs, sessionId);
    const found = lastRecord(text ?? "", (r) => CustomTitleSchema.safeParse(r).success);
    return CustomTitleSchema.safeParse(found).data?.customTitle ?? "";
  } catch {
    return "";
  }
}

async function toConversation(
  ref: ServerRef, pid: number, r: ConversationRecord, io: ConversationIo,
): Promise<LiveConversation> {
  // "derived": Claude made the name up from the folder, also after a server restart.
  const own = r.nameSource === "derived" ? "" : r.name ?? "";
  const name = own === "" ? await transcriptTitle(ref, r.sessionId, io) : own;
  const bridge = r.bridgeSessionId ?? "";
  return {
    pid,
    sessionId: r.sessionId,
    title: name === "" ? NEW_CONVERSATION : name,
    busy: r.status === "busy",
    url: BRIDGE_ID_RE.test(bridge) ? `https://claude.ai/code/${bridge}` : null,
  };
}

export async function listConversations(ref: ServerRef, io: ConversationIo = conversationIo): Promise<LiveConversation[]> {
  const pids = childrenOf(await io.processTable(), ref.serverPid);
  const found = await Promise.all(pids.map(async (pid) => {
    const record = await recordOf(ref, pid, io);
    return record === null ? [] : [await toConversation(ref, pid, record, io)];
  }));
  return found.flat();
}

export async function endConversation(
  ref: ServerRef, sessionId: string, io: ConversationIo = conversationIo,
): Promise<"ended" | "not_found"> {
  // A fresh listing right before the signal: pids get reused.
  const target = (await listConversations(ref, io)).find((c) => c.sessionId === sessionId);
  if (target === undefined) return "not_found";
  try {
    io.interrupt(target.pid);
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") return "not_found";
    throw err;
  }
  return "ended";
}
