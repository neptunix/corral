import type { Context, Hono } from "hono";
import { z } from "zod";

import type { GatewayStatus } from "../../shared/gateway-schema.ts";
import { UUID_RE } from "../herdr.ts";
import { NAME_MAX } from "../spawn.ts";
import { endConversation, listConversations } from "./conversations.ts";
import { type GatewayManager, GatewayRefusal } from "./manager.ts";

export interface GatewayConversationIo {
  readonly list: typeof listConversations;
  readonly end: typeof endConversation;
}

const ConfigureBodySchema = z.strictObject({
  enabled: z.boolean().optional(),
  env: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(NAME_MAX).optional(),
});
const EndBodySchema = z.strictObject({});

const failure = (code: string, message: string) => ({ error: { code, message } });

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(await c.req.json());
  } catch {
    return null;
  }
}

type ServerRef = NonNullable<ReturnType<GatewayManager["server"]>>;
const refOf = ({ env, dir, pid }: ServerRef) => ({ configDirs: env.claudeConfigDirs, dir, serverPid: pid });

export function mountGatewayRoutes(app: Hono, a: {
  readonly gateway: GatewayManager | undefined;
  readonly conversations?: GatewayConversationIo | undefined;
}): void {
  const { gateway } = a;
  const io = a.conversations ?? { list: listConversations, end: endConversation };
  const unavailable = (c: Context) => c.json(failure("unavailable", "no gateway"), 503);

  async function statusOf(m: GatewayManager): Promise<GatewayStatus> {
    const status = m.status();
    const server = m.server();
    if (server === null) return status;
    try {
      const found = await io.list(refOf(server));
      return { ...status, conversations: found.map(({ pid: _pid, ...rest }) => rest) };
    } catch (err) {
      console.warn(`[gateway] cannot list conversations: ${err instanceof Error ? err.message : String(err)}`);
      return status;
    }
  }

  app.get("/api/gateway", async (c) => (gateway === undefined ? unavailable(c) : c.json(await statusOf(gateway))));

  app.post("/api/gateway", async (c) => {
    if (gateway === undefined) return unavailable(c);
    const body = await readBody(c, ConfigureBodySchema);
    if (body === null) return c.json(failure("validation", "expected { enabled?, env?, name? }"), 400);
    try {
      await gateway.configure(body);
    } catch (err) {
      if (!(err instanceof GatewayRefusal)) throw err;
      return c.json(failure(err.code === 400 ? "validation" : "conflict", err.message), err.code);
    }
    return c.json(await statusOf(gateway));
  });

  app.post("/api/gateway/conversations/:sid/end", async (c) => {
    if (gateway === undefined) return unavailable(c);
    const sid = c.req.param("sid");
    if (!UUID_RE.test(sid) || (await readBody(c, EndBodySchema)) === null) {
      return c.json(failure("validation", "expected a session uuid and {}"), 400);
    }
    const server = gateway.server();
    if (server === null || (await io.end(refOf(server), sid)) === "not_found") {
      return c.json(failure("not_found", "no such conversation"), 404);
    }
    return c.json(await statusOf(gateway));
  });
}
