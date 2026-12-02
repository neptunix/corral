import { VoiceModeSchema } from "@shared/voice-schema";
import { Hono } from "hono";
import { z } from "zod";

import type { VoiceEngine } from "./engine.ts";

const MasterBody = z.object({ enabled: z.boolean() });
const ModeBody = z.object({ mode: VoiceModeSchema });
const SessionBody = z.object({ sessionId: z.string().min(1), enabled: z.boolean() });

async function parseBody<T>(req: Request, schema: z.ZodType<T>): Promise<T | string> {
  let raw: unknown;
  try { raw = await req.json(); } catch { return "invalid JSON body"; }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : parsed.error.issues.map((i) => i.message).join("; ");
}

export function createVoiceRoutes(engine: VoiceEngine): Hono {
  const app = new Hono();

  app.post("/master", async (c) => {
    const b = await parseBody(c.req.raw, MasterBody);
    if (typeof b === "string") return c.json({ error: { code: "validation", message: b } }, 400);
    await engine.setMaster(b.enabled);
    return c.json({ ok: true });
  });
  app.post("/mode", async (c) => {
    const b = await parseBody(c.req.raw, ModeBody);
    if (typeof b === "string") return c.json({ error: { code: "validation", message: b } }, 400);
    await engine.setMode(b.mode);
    return c.json({ ok: true });
  });
  app.post("/session", async (c) => {
    const b = await parseBody(c.req.raw, SessionBody);
    if (typeof b === "string") return c.json({ error: { code: "validation", message: b } }, 400);
    await engine.setSession(b.sessionId, b.enabled);
    return c.json({ ok: true });
  });
  app.get("/entries/:id", (c) => {
    const text = engine.entryText(c.req.param("id"));
    if (text === null) return c.json({ error: { code: "not-found", message: "unknown entry" } }, 404);
    return c.json({ text });
  });
  app.get("/clip/:id", (c) => {
    const clip = engine.clip(c.req.param("id"));
    if (clip === null) return c.json({ error: { code: "not-found", message: "unknown clip" } }, 404);
    return c.body(new Uint8Array(clip.audio), 200, { "Content-Type": clip.mime });
  });

  return app;
}
