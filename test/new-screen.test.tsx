// @vitest-environment jsdom
import type { BoardFrame, EnrichedSessionLink, SpawnPreset } from "@shared/board-schema";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { boardFrame, boardState, emit, fakeBackend, fakeMatchMedia, globalState, link, task } from "./fixtures/phone";
import { ThemeProvider } from "../web/src/components/ThemeProvider";
import { PhoneApp } from "../web/src/phone/PhoneApp";

vi.mock("../web/src/components/SessionModal", () => ({
  SessionModal: (p: { readonly paneId: string; readonly title: string; readonly awaitAgent: boolean }) =>
    <p data-testid="terminal">{`${p.paneId}|${p.title}|${String(p.awaitAgent)}`}</p>,
}));

type Reply = { readonly status: number; readonly body: unknown } | "lost";

interface Server {
  boards: BoardFrame[];
  create: () => Promise<Reply>;
  spawn: () => Promise<Reply>;
  patch: () => Promise<Reply>;
  /** Answers a board read with what the card held when it was asked. */
  state: (body: unknown) => Promise<Reply>;
  sessions: EnrichedSessionLink[];
  card: { title: string; description: string };
  envs: Record<string, { reachable: boolean; label?: string }>;
  repos: { name: string }[];
  readonly writes: { readonly method: string; readonly url: string; readonly body: unknown }[];
  readonly reads: string[];
}

const ok = (body: unknown): Promise<Reply> => Promise.resolve({ status: 200, body });
const refusal = (status: number, code: string, message: string): Promise<Reply> =>
  Promise.resolve({ status, body: { error: { code, message } } });
const lost = (): Promise<Reply> => Promise.resolve("lost");
const spawned = { ...link("p9"), sessionId: null, idempotent: false };

const PLAN: SpawnPreset = { id: "plan", title: "Plan first", text: "/plan" };

function serve(over: Partial<Server> = {}): Server {
  const server: Server = {
    boards: [boardFrame("b1", "Kitchen"), { ...boardFrame("b2", "Garden"), spawnPresets: [PLAN], defaultSpawnPresetId: "plan" }],
    create: () => ok(task("t1", "created")),
    spawn: () => ok(spawned),
    patch: () => ok(task("t1", "updated")),
    state: ok,
    sessions: [],
    card: { title: "created", description: "" },
    envs: { laptop: { reachable: true, label: "Laptop" } },
    repos: [{ name: "recipes-app" }],
    writes: [], reads: [], ...over,
  };
  fakeBackend();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url === "/api/theme") return new Response("{}");
    if (method === "GET") server.reads.push(url);
    else {
      const body = z.string().transform((s): unknown => JSON.parse(s)).parse(init?.body);
      server.writes.push({ method, url, body });
      // The card holds what was last written to it.
      const text = z.object({ title: z.string().optional(), description: z.string().optional() }).parse(body);
      if (!url.endsWith("/spawn")) {
        server.card = { title: text.title ?? server.card.title, description: text.description ?? server.card.description };
      }
    }
    const reply = method === "POST" && url.endsWith("/spawn") ? await server.spawn()
      : method === "POST" ? await server.create()
        : method === "PATCH" ? await server.patch()
          : url === "/api/boards" ? { status: 200, body: server.boards }
            : url === "/api/state?view=recent" ? { status: 200, body: globalState({ envs: server.envs, recent: [], waitingByBoard: {} }) }
              : url.endsWith("/spawn-targets") ? { status: 200, body: { spaces: [], repos: server.repos } }
                : await server.state(boardState(url.slice(-2), "Board", [{ ...task("t1", server.card.title, server.sessions), description: server.card.description }]));
    if (reply === "lost") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  return server;
}

beforeEach(() => { window.history.replaceState(null, ""); fakeMatchMedia(true); });
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  window.localStorage.clear(); window.sessionStorage.clear();
});

const app = () => render(<StrictMode><ThemeProvider><PhoneApp /></ThemeProvider></StrictMode>);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string | RegExp) => { fireEvent.click(button(name)); };
const start = () => button(/^Start(ing…)?$/);
const type = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };
const valueOf = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
const choice = (label: string): HTMLSelectElement => {
  const el = screen.getByText(label, { selector: "label" }).nextElementSibling;
  if (!(el instanceof HTMLSelectElement)) throw new Error(`no select after ${label}`);
  return el;
};
const settle = () => act(async () => { await new Promise<void>((r) => { setTimeout(r, 30); }); });
const back = () => act(async () => { window.history.back(); await new Promise<void>((r) => { setTimeout(r, 30); }); });
const ready = () => waitFor(() => { expect(choice("Where it runs").value).toBe("new:recipes-app"); });

async function openNew(): Promise<void> {
  app();
  click("New");
  await ready();
}

async function fillAndStart(title = "Fix sync", what = "Items disappear."): Promise<void> {
  type("Title", title);
  type("What to do", what);
  click("Start");
  await settle();
}

const methods = (server: Server) => server.writes.map((w) => `${w.method} ${w.url}`);
const spawnBody = (server: Server) => server.writes.filter((w) => w.url.endsWith("/spawn")).at(-1)?.body;
const AT = { env: "laptop", targetWorkspaceId: null, repo: "recipes-app", spawnedBy: "operator" };

/** A reply the test releases by hand. */
function held(): { readonly reply: () => Promise<Reply>; readonly release: (r: Reply) => Promise<void> } {
  let resolve: (r: Reply) => void = () => undefined;
  const promise = new Promise<Reply>((r) => { resolve = r; });
  return { reply: () => promise, release: async (r) => { resolve(r); await settle(); } };
}

describe("New: what is sent", () => {
  it("sends the task as a brief where the board has no default, then opens the terminal and empties the form", async () => {
    const server = serve();
    await openNew();
    expect(choice("Where it runs").selectedOptions[0]?.textContent).toBe("Laptop · ＋ recipes-app");
    click(/^Options/);
    expect(choice("Start command").selectedOptions[0]?.textContent).toBe("Send the task");
    await fillAndStart(" Починить синхронизацию ", "Записи пропадают.");
    expect(server.writes[0]).toEqual({
      method: "POST", url: "/api/boards/b1/tasks",
      body: { title: "Починить синхронизацию", description: "Записи пропадают." },
    });
    expect(spawnBody(server)).toEqual({ ...AT, brief: "Починить синхронизацию\n\nЗаписи пропадают." });
    expect(screen.getByTestId("terminal").textContent).toBe("p9|Починить синхронизацию|true");
    expect(window.sessionStorage.getItem("corral.phone.new")).toBeNull();
    await back();
    expect(valueOf("Title")).toBe("");
  });

  it("sends a board's default start command, and neither for No command", async () => {
    const server = serve();
    await openNew();
    fireEvent.change(screen.getByLabelText("Board"), { target: { value: "b2" } });
    await ready();
    await fillAndStart();
    expect(spawnBody(server)).toEqual({ ...AT, startCommand: "/plan" });
    await back();
    click(/^Options/);
    await ready();
    fireEvent.change(choice("Start command"), { target: { value: "" } });
    await fillAndStart();
    expect(spawnBody(server)).toEqual(AT);
  });

  it("selects the other board's default when the board changes, and remembers the board", async () => {
    serve();
    await openNew();
    click(/^Options/);
    fireEvent.change(screen.getByLabelText("Board"), { target: { value: "b2" } });
    expect(choice("Start command").selectedOptions[0]?.textContent).toBe("Plan first");
    cleanup();
    window.sessionStorage.clear();
    await openNew();
    expect(valueOf("Board")).toBe("b2");
  });

  it("keeps model and Remote Control under Options and sends them", async () => {
    const server = serve();
    await openNew();
    expect(screen.queryByText("Remote Control")).toBeNull();
    click(/^Options/);
    fireEvent.change(choice("Model"), { target: { value: "opus" } });
    fireEvent.click(screen.getByRole("checkbox"));
    await fillAndStart("T", "");
    expect(spawnBody(server)).toEqual({ ...AT, model: "opus", remoteControl: true, brief: "T" });
  });

  it("offers the environment where there is more than one", async () => {
    serve({ envs: { laptop: { reachable: true }, server: { reachable: true } } });
    app();
    click("New");
    await waitFor(() => { expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Environment" }).value).toBe("laptop"); });
  });
});

describe("New: which board", () => {
  it("falls back to the board last viewed, and ignores a remembered one that is gone", async () => {
    window.localStorage.setItem("corral.phone.new-board", "deleted");
    window.localStorage.setItem("corral.phone.board", JSON.stringify("b2"));
    serve();
    await openNew();
    expect(valueOf("Board")).toBe("b2");
  });

  it("persists the board picked on Board", async () => {
    serve();
    app();
    click("Board");
    await settle();
    fireEvent.click(screen.getByRole("heading", { level: 1 }).querySelector("button")!);
    click("Garden");
    await settle();
    expect(window.localStorage.getItem("corral.phone.board")).toBe(JSON.stringify("b2"));
  });
});

describe("New: what blocks Start", () => {
  it("needs a title and a place, and warns about an empty description", async () => {
    serve();
    await openNew();
    expect(start().disabled).toBe(true);
    expect(screen.getByText(/The description is empty/)).toBeTruthy();
    type("Title", "   ");
    expect(start().disabled).toBe(true);
    type("Title", "T");
    expect(start().disabled).toBe(false);
    type("What to do", "x");
    expect(screen.queryByText(/The description is empty/)).toBeNull();
  });

  it("stays disabled with nowhere to run", async () => {
    serve({ repos: [] });
    app();
    click("New");
    await waitFor(() => { expect(screen.getByText(/No spaces or configured repos/)).toBeTruthy(); });
    type("Title", "T");
    expect(start().disabled).toBe(true);
  });

  it("picks an environment that arrives after the screen is open", async () => {
    const server = serve({ envs: {} });
    app();
    click("New");
    await settle();
    expect(start().disabled).toBe(true);
    emit(globalState({ envs: { ...server.envs, laptop: { reachable: true } }, recent: [], waitingByBoard: {} }));
    await ready();
  });

  it("creates and spawns once on a double tap", async () => {
    const creating = held();
    const server = serve({ create: creating.reply });
    await openNew();
    type("Title", "T");
    const go = start();
    act(() => { go.click(); go.click(); });
    await creating.release({ status: 201, body: task("t1", "T") });
    expect(methods(server)).toEqual(["POST /api/boards/b1/tasks", "POST /api/boards/b1/tasks/t1/spawn"]);
  });
});

describe("New: a failed start", () => {
  const failed = () => serve({ spawn: () => refusal(413, "too_large", "brief exceeds 32768 bytes") });

  it("keeps the fields, locks the board and retries on the same card with the edited text", async () => {
    const server = failed();
    await openNew();
    await fillAndStart("T", "long");
    expect(screen.getByText("brief exceeds 32768 bytes")).toBeTruthy();
    expect(valueOf("What to do")).toBe("long");
    expect(screen.getByLabelText<HTMLSelectElement>("Board").disabled).toBe(true);
    expect(button("Open card")).toBeTruthy();
    expect(button("Start over")).toBeTruthy();
    server.spawn = () => ok(spawned);
    server.writes.length = 0;
    type("What to do", "short");
    click("Start");
    await settle();
    expect(methods(server)).toEqual(["PATCH /api/boards/b1/tasks/t1", "POST /api/boards/b1/tasks/t1/spawn"]);
    expect(server.writes[0]?.body).toEqual({ description: "short" });
    expect(server.reads).toContain("/api/state?board=b1");
    expect(spawnBody(server)).toEqual({ ...AT, brief: "T\n\nshort" });
    expect(screen.getByTestId("terminal")).toBeTruthy();
  });

  it("does not write the card again when the form was not edited", async () => {
    const server = failed();
    await openNew();
    await fillAndStart();
    server.writes.length = 0;
    click("Start");
    await settle();
    expect(methods(server)).toEqual(["POST /api/boards/b1/tasks/t1/spawn"]);
  });

  it("opens a session that has appeared on the card instead of starting another", async () => {
    const server = failed();
    await openNew();
    await fillAndStart("T", "x");
    const closed = link("p1");
    server.sessions = [{ ...closed, live: null }, link("p7")];
    server.writes.length = 0;
    click("Start");
    await settle();
    expect(methods(server)).toEqual([]);
    expect(screen.getByTestId("terminal").textContent).toBe("p7|T|true");
  });

  it("opens the card, and Start over forgets it", async () => {
    const server = failed();
    await openNew();
    await fillAndStart();
    click("Open card");
    await waitFor(() => { expect(screen.getByRole("heading", { level: 1, name: "Fix sync" })).toBeTruthy(); });
    await back();
    await ready();
    click("Start over");
    expect(valueOf("Title")).toBe("");
    expect(screen.queryByRole("button", { name: "Open card" })).toBeNull();
    expect(screen.getByLabelText<HTMLSelectElement>("Board").disabled).toBe(false);
    server.writes.length = 0;
    await fillAndStart();
    expect(methods(server)[0]).toBe("POST /api/boards/b1/tasks");
  });

  it("says the card may already exist when the reply to the create is lost", async () => {
    serve({ create: lost });
    await openNew();
    await fillAndStart();
    expect(screen.getByRole("alert").textContent).toMatch(/card may already exist/);
    expect(valueOf("Title")).toBe("Fix sync");
  });

  it("says a session may still be starting when the reply to the spawn is lost", async () => {
    serve({ spawn: lost });
    await openNew();
    await fillAndStart();
    expect(screen.getByRole("alert").textContent).toMatch(/session may still be starting/);
  });

  it("restores the form and the card id after a reload", async () => {
    const server = failed();
    await openNew();
    await fillAndStart("Суп", "сварить");
    cleanup();
    window.history.replaceState(null, "");
    server.spawn = () => ok(spawned);
    server.writes.length = 0;
    await openNew();
    expect([valueOf("Title"), valueOf("What to do")]).toEqual(["Суп", "сварить"]);
    click("Start");
    await settle();
    expect(methods(server)).toEqual(["POST /api/boards/b1/tasks/t1/spawn"]);
  });
});

describe("New: while a start is in flight", () => {
  async function inFlight(): Promise<ReturnType<typeof held>> {
    const spawning = held();
    serve({ spawn: spawning.reply });
    await openNew();
    await fillAndStart("T", "x");
    expect(start().textContent).toBe("Starting…");
    expect(start().disabled).toBe(true);
    return spawning;
  }
  const done: Reply = { status: 200, body: spawned };

  it("ignores Back, and Back works again afterwards", async () => {
    const spawning = await inFlight();
    const depth = () => z.object({ corralDepth: z.number() }).safeParse(window.history.state).data?.corralDepth ?? 0;
    expect(depth()).toBe(1);
    await back();
    await settle();
    expect(depth()).toBe(1);
    await spawning.release({ status: 500, body: { error: { code: "spawn_error", message: "no herdr" } } });
    await settle();
    expect(depth()).toBe(0);
    expect(screen.getByText("no herdr")).toBeTruthy();
  });

  it("opens no terminal over another tab, and offers it on New", async () => {
    const spawning = await inFlight();
    click("Recent");
    await spawning.release(done);
    expect(screen.queryByTestId("terminal")).toBeNull();
    click("New");
    await ready();
    expect(valueOf("Title")).toBe("");
    click("Open terminal");
    expect(screen.getByTestId("terminal").textContent).toBe("p9|T|true");
  });

  it("opens the terminal when the operator has come back to New", async () => {
    const spawning = await inFlight();
    click("Recent");
    await settle();
    click("New");
    expect(start().textContent).toBe("Starting…");
    await spawning.release(done);
    expect(screen.getByTestId("terminal").textContent).toBe("p9|T|true");
  });

  it("opens no terminal over a screen opened from More", async () => {
    const spawning = await inFlight();
    click(/^More/);
    await spawning.release(done);
    expect(screen.queryByTestId("terminal")).toBeNull();
    expect(screen.getByRole("button", { name: /^Usage/ })).toBeTruthy();
  });
});

const pick = (name: string, value: string) => { fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } }); };
const picked = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name }).selectedOptions[0]?.textContent;
const reload = async (): Promise<void> => { cleanup(); window.history.replaceState(null, ""); await openNew(); };
const failing = (over: Partial<Server> = {}) => serve({ spawn: () => refusal(500, "spawn_error", "no herdr"), ...over });

describe("New: the board stays", () => {
  it("after a successful start", async () => {
    serve();
    await openNew();
    pick("Board", "b2");
    await ready();
    await fillAndStart();
    await back();
    expect(valueOf("Board")).toBe("b2");
  });

  it("after Start over", async () => {
    failing();
    await openNew();
    pick("Board", "b2");
    await ready();
    await fillAndStart();
    click("Start over");
    expect(valueOf("Board")).toBe("b2");
  });
});

describe("New: the chosen start command", () => {
  it("survives a tab switch and a reload, and is reset by a board change", async () => {
    serve();
    await openNew();
    click(/^Options/);
    pick("Start command", "");
    expect(picked("Start command")).toBe("No command");
    click("Recent");
    click("New");
    await ready();
    click(/^Options/);
    expect(picked("Start command")).toBe("No command");
    await reload();
    click(/^Options/);
    expect(picked("Start command")).toBe("No command");
    pick("Board", "b2");
    expect(picked("Start command")).toBe("Plan first");
    pick("Board", "b1");
    expect(picked("Start command")).toBe("Send the task");
  });

  it("says so when the chosen preset was deleted, and uses the default", async () => {
    const server = serve();
    server.boards = [{ ...boardFrame("b1", "Kitchen"), spawnPresets: [PLAN] }];
    await openNew();
    click(/^Options/);
    pick("Start command", "plan");
    server.boards = [boardFrame("b1", "Kitchen")];
    await reload();
    await waitFor(() => { expect(screen.getByText(/no longer on this board.*Send the task/)).toBeTruthy(); });
    await fillAndStart("T", "x");
    expect(spawnBody(server)).toEqual({ ...AT, brief: "T\n\nx" });
  });

  it("takes the board's current default each time New opens, keeping the choices", async () => {
    const server = serve();
    app();
    await settle();
    server.boards = [{ ...boardFrame("b1", "Kitchen"), spawnPresets: [PLAN], defaultSpawnPresetId: "plan" }];
    click("New");
    await ready();
    click(/^Options/);
    await waitFor(() => { expect(picked("Start command")).toBe("Plan first"); });
    pick("Start command", "");
    pick("Model", "opus");
    click("Recent");
    click("New");
    await ready();
    click(/^Options/);
    await settle();
    expect([picked("Start command"), picked("Model"), picked("Where it runs")])
      .toEqual(["No command", "opus", "Laptop · ＋ recipes-app"]);
  });
});

describe("New: text edited on the card", () => {
  const edited = { title: "Fix sync", description: "shorter, from the card" };

  it("shows in the form when New is shown again, except fields edited in New", async () => {
    const server = failing();
    await openNew();
    await fillAndStart("Fix sync", "long");
    type("Title", "Mine");
    click("Open card");
    server.card = { title: "Card title", description: edited.description };
    await back();
    await waitFor(() => { expect(valueOf("What to do")).toBe(edited.description); });
    expect(valueOf("Title")).toBe("Mine");
  });

  it("is what the retry sends, without overwriting the card", async () => {
    const server = failing();
    await openNew();
    await fillAndStart("Fix sync", "long");
    server.card = edited;
    server.spawn = () => ok(spawned);
    server.writes.length = 0;
    click("Start");
    await settle();
    expect(methods(server)).toEqual(["POST /api/boards/b1/tasks/t1/spawn"]);
    expect(spawnBody(server)).toEqual({ ...AT, brief: `Fix sync\n\n${edited.description}` });
  });
});

describe("New: a reload during a start", () => {
  const never = (): Promise<Reply> => new Promise<Reply>(() => undefined);

  it.each([
    ["create", { create: never }, /card may already exist/],
    ["spawn", { spawn: never }, /session may still be starting/],
  ] as const)("warns when the %s reply never came", async (_step, over, message) => {
    serve(over);
    await openNew();
    await fillAndStart();
    await reload();
    expect(screen.getByRole("alert").textContent).toMatch(message);
  });

  it("warns again after a lost reply, and not after a refusal", async () => {
    serve({ spawn: lost });
    await openNew();
    await fillAndStart();
    await reload();
    expect(screen.getByRole("alert").textContent).toMatch(/session may still be starting/);
    cleanup();
    window.sessionStorage.clear();
    failing();
    await reload();
    await fillAndStart();
    await reload();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("New: without a board", () => {
  it("still shows the error and the started session", async () => {
    const spawning = held();
    const server = serve({ spawn: spawning.reply });
    await openNew();
    await fillAndStart("T", "x");
    click("Recent");
    await spawning.release({ status: 200, body: spawned });
    server.boards = [];
    click("New");
    await waitFor(() => { expect(screen.getByText("No boards")).toBeTruthy(); });
    expect(button("Open terminal")).toBeTruthy();
  });

  it("keeps the lost-reply warning", async () => {
    const server = serve({ create: lost });
    await openNew();
    await fillAndStart();
    server.boards = [];
    cleanup();
    window.history.replaceState(null, "");
    app();
    click("New");
    await waitFor(() => { expect(screen.getByText("No boards")).toBeTruthy(); });
    expect(screen.getByRole("alert").textContent).toMatch(/card may already exist/);
  });
});

describe("New: one look", () => {
  it("draws every field alike", async () => {
    serve({ envs: { laptop: { reachable: true }, server: { reachable: true } } });
    app();
    click("New");
    await waitFor(() => { expect(screen.getByRole("combobox", { name: "Environment" })).toBeTruthy(); });
    click(/^Options/);
    for (const name of ["Board", "Environment", "Where it runs", "Model", "Start command"]) {
      const classes = screen.getByRole("combobox", { name }).className.split(" ");
      expect(classes).toContain("bg-card");
      expect(classes).not.toContain("bg-background");
    }
  });
});

const alert = () => screen.getByRole("alert").textContent;
const retry = async (): Promise<void> => { click("Start"); await settle(); };

describe("New: the retry order", () => {
  it("looks for a session after saving the card", async () => {
    const server = failing();
    await openNew();
    await fillAndStart("T", "long");
    server.patch = () => { server.sessions = [link("p7")]; return ok(task("t1", "T")); };
    server.writes.length = 0;
    type("What to do", "short");
    await retry();
    expect(methods(server)).toEqual(["PATCH /api/boards/b1/tasks/t1"]);
    expect(screen.getByTestId("terminal").textContent).toBe("p7|T|true");
  });

  it("ignores a card read that is older than the last start", async () => {
    const server = failing();
    await openNew();
    await fillAndStart("T", "long");
    const release: (() => void)[] = [];
    server.state = (body) => new Promise<Reply>((resolve) => { release.push(() => { resolve({ status: 200, body }); }); });
    click("Recent");
    click("New");
    await ready();
    expect(release.length).toBeGreaterThan(0);
    server.state = ok;
    type("What to do", "short");
    await retry();
    await act(async () => { for (const r of release) r(); });
    await settle();
    expect(valueOf("What to do")).toBe("short");
  });

  it.each([
    ["read", (server: Server) => { server.state = () => refusal(500, "read_failed", "board unreadable"); }, "board unreadable"],
    ["update", (server: Server) => { server.patch = () => refusal(400, "validation", "title too long"); }, "title too long"],
  ] as const)("keeps the session warning when the %s is refused", async (_step, refuse, message) => {
    const server = serve({ spawn: lost });
    await openNew();
    await fillAndStart("T", "x");
    refuse(server);
    type("What to do", "y");
    await retry();
    expect(alert()).toContain(message);
    expect(alert()).toMatch(/session may still be starting/);
    await reload();
    expect(alert()).toMatch(/session may still be starting/);
    type("What to do", "z");
    await retry();
    expect(alert()).toContain(message);
    expect(alert()).toMatch(/session may still be starting/);
  });

  it("offers Start over to clear a lost create's warning", async () => {
    serve({ create: lost });
    await openNew();
    await fillAndStart();
    expect(screen.queryByRole("button", { name: "Open card" })).toBeNull();
    click("Start over");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(valueOf("Title")).toBe("");
    await reload();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers Start over for a lost create without a board", async () => {
    const server = serve({ create: lost });
    await openNew();
    await fillAndStart();
    server.boards = [];
    cleanup();
    window.history.replaceState(null, "");
    app();
    click("New");
    await waitFor(() => { expect(screen.getByText("No boards")).toBeTruthy(); });
    click("Start over");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
