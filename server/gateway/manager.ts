import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

import type { HerdrEnv } from "../../environments.ts";
import { GATEWAY_CAPACITY, type GatewayPhase, type GatewayStatus } from "../../shared/gateway-schema.ts";
import { withMutex, writeAtomic } from "../atomic-store.ts";
import type { closePane, paneInterrupt, paneProcesses, paneRun, readVisible, workspaceCreate } from "../herdr.ts";
import { makeGuarded } from "../scheduler.ts";
import type { ServerRef } from "./conversations.ts";
import { launchLine } from "./folder.ts";
import { classifyPane, type PaneOwner, readScreen } from "./pane.ts";

const TICK_MS = 5000;
const RELAUNCH_MS = 60_000;
const STOP_WAIT_MS = 15_000;
const STOP_POLL_MS = 500;
const NO_ANSWER = "herdr does not answer";

const StateSchema = z.object({
  enabled: z.boolean(),
  env: z.string().nullable(),
  name: z.string(),
  paneId: z.string().nullable(),
});
type State = Readonly<z.infer<typeof StateSchema>>;

export interface GatewayDeps {
  readonly envs: readonly HerdrEnv[];
  readonly statePath: string;
  readonly hostname: string;
  readonly port: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Writes the gateway folder and returns its real path. */
  readonly writeFolder: (name: string) => Promise<string>;
  readonly herdr: {
    readonly paneProcesses: typeof paneProcesses;
    readonly readVisible: typeof readVisible;
    readonly workspaceCreate: typeof workspaceCreate;
    readonly paneRun: typeof paneRun;
    readonly paneInterrupt: typeof paneInterrupt;
    readonly closePane: typeof closePane;
  };
}

interface Change {
  readonly enabled?: boolean | undefined;
  readonly env?: string | undefined;
  readonly name?: string | undefined;
}

export interface GatewayManager {
  init(): Promise<void>;
  tick(): Promise<void>;
  start(): void;
  stop(): void;
  configure(p: Change): Promise<GatewayStatus>;
  status(): GatewayStatus;
  isHidden: (envId: string, paneId: string) => boolean;
  server(): ServerRef | null;
}

export class GatewayRefusal extends Error {
  readonly code: 400 | 409;
  constructor(code: 400 | 409, message: string) {
    super(message);
    this.code = code;
  }
}

/** What this process knows about the pane; dropped when the gateway is turned off. */
interface Live {
  phase: GatewayPhase;
  detail: string;
  nextAttemptAt: number | null;
  ours: boolean;
  serverPid: number | null;
  launchedAt: number | null;
  miss: "shell" | "lost" | null;
}

const fresh = (): Live => ({
  phase: "starting", detail: "", nextAttemptAt: null, ours: false, serverPid: null, launchedAt: null, miss: null,
});

function loadState(filePath: string, hostname: string): State {
  const off: State = { enabled: false, env: null, name: hostname.replace(/\.local$/, ""), paneId: null };
  if (!existsSync(filePath)) return off;
  try {
    return StateSchema.parse(JSON.parse(readFileSync(filePath, "utf8")));
  } catch (err) {
    console.warn(`[gateway] unreadable state file, staying off: ${messageOf(err)}`);
    return off;
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const lastLines = (screen: string): string =>
  screen.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "").slice(-5).join("\n");

export function createGatewayManager(deps: GatewayDeps): GatewayManager {
  const { herdr } = deps;
  let state = loadState(deps.statePath, deps.hostname);
  let live = fresh();
  let dir: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const locked = <T>(fn: () => Promise<T>): Promise<T> => withMutex(deps.statePath, fn);
  const localEnv = (id: string | null): HerdrEnv | undefined =>
    deps.envs.find((e) => e.id === id && e.kind === "local");
  const folder = async (): Promise<string> => (dir ??= await deps.writeFolder(state.name));
  /** When the last launch stops counting as "starting"; null once it has. */
  const graceEnd = (): number | null => {
    const end = live.launchedAt === null ? 0 : live.launchedAt + RELAUNCH_MS;
    return deps.now() < end ? end : null;
  };

  function save(next: State): void {
    writeAtomic(deps.statePath, JSON.stringify(next));
    state = next;
  }

  async function ownerOf(env: HerdrEnv): Promise<PaneOwner> {
    if (state.paneId === null) return { kind: "gone" };
    return classifyPane(await herdr.paneProcesses(env, state.paneId), await folder());
  }

  function unanswered(reason: string): void {
    if (live.detail !== NO_ANSWER) console.warn(`[gateway] ${reason}`);
    live.detail = NO_ANSWER;
  }

  function settle(phase: GatewayPhase, nextAttemptAt: number | null = null): void {
    live.phase = phase;
    live.nextAttemptAt = nextAttemptAt;
    live.miss = null;
  }

  async function launch(env: HerdrEnv): Promise<void> {
    live.launchedAt = deps.now();
    live.miss = null;
    dir = await deps.writeFolder(state.name);
    let paneId = state.paneId;
    if (paneId === null) {
      const created = await herdr.workspaceCreate(env, dir, "corral gateway");
      if (created.rootPaneId === undefined) throw new Error("workspace create returned no pane");
      paneId = created.rootPaneId;
      save({ ...state, paneId });
    }
    live.ours = true;
    await herdr.paneRun(env, paneId, launchLine({ spawnCommand: env.spawnCommand, port: deps.port }));
  }

  async function observe(env: HerdrEnv): Promise<void> {
    const startingUntil = graceEnd();
    // Nothing to read after a failed create; keep its reason on screen.
    if (state.paneId === null && startingUntil !== null) {
      live.nextAttemptAt = startingUntil;
      return;
    }
    const owner = await ownerOf(env);
    if (owner.kind === "unknown") {
      unanswered("the pane reports no processes");
      return;
    }
    live.serverPid = owner.kind === "gateway" ? owner.serverPid : null;
    live.ours = owner.kind === "gateway" || owner.kind === "shell" || (startingUntil !== null && live.ours);
    const screen = live.ours && owner.kind !== "gone" && state.paneId !== null
      ? await herdr.readVisible(env, state.paneId) : "";
    live.detail = lastLines(screen);

    const seen = owner.kind === "gateway" ? readScreen(screen) : "other";
    if (seen !== "other") {
      settle(seen === "running" ? "running" : "waiting");
      return;
    }
    if (startingUntil !== null) {
      settle("starting", owner.kind === "gateway" ? null : startingUntil);
      return;
    }
    if (owner.kind === "gateway") {
      settle("not_working");
      return;
    }
    if (state.paneId === null) {
      settle("starting");
      await launch(env);
      return;
    }
    live.nextAttemptAt = null;
    const miss = owner.kind === "shell" ? "shell" : "lost";
    if (live.miss !== miss) {
      live.miss = miss;
      return;
    }
    live.phase = "not_working";
    live.nextAttemptAt = deps.now() + RELAUNCH_MS;
    if (miss === "lost") save({ ...state, paneId: null });
    await launch(env);
  }

  async function supervise(): Promise<void> {
    if (!state.enabled) return;
    const env = localEnv(state.env);
    if (env === undefined) {
      live.phase = "not_working";
      live.detail = `environment "${state.env ?? ""}" is not a local environment in the config`;
      return;
    }
    try {
      await observe(env);
    } catch (err) {
      unanswered(messageOf(err));
    }
  }

  /** Returns once the pane is closed or is not ours; throws with nothing saved otherwise. */
  async function stopServer(): Promise<void> {
    const env = localEnv(state.env);
    const { paneId } = state;
    if (env === undefined || paneId === null) return;
    try {
      let owner = await ownerOf(env);
      if ((owner.kind === "gone" || owner.kind === "foreign") && graceEnd() !== null) {
        throw new GatewayRefusal(409, "still starting, try again in a minute");
      }
      if (owner.kind === "gateway") {
        await herdr.paneInterrupt(env, paneId);
        const deadline = deps.now() + STOP_WAIT_MS;
        do {
          await deps.sleep(STOP_POLL_MS);
          owner = await ownerOf(env);
        } while (owner.kind !== "shell" && owner.kind !== "gone" && deps.now() < deadline);
      }
      if (owner.kind === "unknown") throw new GatewayRefusal(409, NO_ANSWER);
      if (owner.kind === "gateway" || owner.kind === "shell") await herdr.closePane(env, paneId);
    } catch (err) {
      if (err instanceof GatewayRefusal) throw err;
      console.warn(`[gateway] stop failed: ${messageOf(err)}`);
      throw new GatewayRefusal(409, NO_ANSWER);
    }
  }

  function status(): GatewayStatus {
    return {
      enabled: state.enabled,
      env: state.env,
      envs: deps.envs.filter((e) => e.kind === "local").map((e) => ({ id: e.id, label: e.label })),
      name: state.name,
      phase: state.enabled ? live.phase : "off",
      paneId: state.paneId,
      detail: live.detail,
      nextAttemptAt: live.nextAttemptAt,
      capacity: GATEWAY_CAPACITY,
      conversations: [],
    };
  }

  async function apply(p: Change): Promise<GatewayStatus> {
    const enabled = p.enabled ?? state.enabled;
    const env = p.env ?? state.env;
    const name = p.name ?? state.name;
    const turningOn = enabled && !state.enabled;
    if (env !== state.env && state.enabled) {
      throw new GatewayRefusal(409, "turn the gateway off to change its environment");
    }
    if ((env !== state.env || turningOn) && localEnv(env) === undefined) {
      throw new GatewayRefusal(400, env === null ? "choose an environment first" : `"${env}" is not a local environment`);
    }
    if (state.enabled && !enabled) await stopServer();
    if (name !== state.name) dir = await deps.writeFolder(name);
    save({ enabled, env, name, paneId: enabled ? state.paneId : null });
    if (!enabled) live = fresh();
    if (turningOn) await supervise();
    return status();
  }

  const tick = (): Promise<void> => locked(supervise);
  const guardedTick = makeGuarded(tick);

  return {
    init: () => locked(async () => {
      if (!state.enabled) return;
      try {
        dir = await deps.writeFolder(state.name);
      } catch (err) {
        console.warn(`[gateway] cannot write the folder: ${messageOf(err)}`);
      }
      await supervise();
    }),
    tick,
    start: () => { timer ??= setInterval(() => void guardedTick(), TICK_MS); },
    stop: () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    configure: (p) => locked(() => apply(p)),
    status,
    isHidden: (envId, paneId) => live.ours && envId === state.env && paneId === state.paneId,
    server: () => {
      const env = localEnv(state.env);
      return env === undefined || live.serverPid === null || dir === null
        ? null : { configDirs: env.claudeConfigDirs, dir, serverPid: live.serverPid };
    },
  };
}
