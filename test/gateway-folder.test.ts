import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { ensureGatewayGitignore, gatewaySettings, launchLine, writeGatewayFolder } from "../server/gateway/folder.ts";
import { OPERATOR_ALLOW, OPERATOR_ASK } from "../shared/gateway-schema.ts";

const SettingsSchema = z.object({
  permissions: z.object({ allow: z.array(z.string()), ask: z.array(z.string()) }).strict(),
  hooks: z.object({
    UserPromptSubmit: z.tuple([z.object({ hooks: z.tuple([z.object({ type: z.literal("command"), command: z.string() })]) })]),
  }),
});

const NAME = `ann's "box" $HOME`;

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), "gateway-folder-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function hookTitle(settings: string): string {
  const command = SettingsSchema.parse(JSON.parse(settings)).hooks.UserPromptSubmit[0].hooks[0].command;
  const out = execFileSync("sh", ["-c", command], { input: JSON.stringify({ session_id: randomUUID(), prompt: "hi" }), encoding: "utf8" });
  return z.object({ hookSpecificOutput: z.object({ sessionTitle: z.string() }) }).parse(JSON.parse(out))
    .hookSpecificOutput.sessionTitle;
}

describe("launchLine", () => {
  it("drops the herdr variables and starts an operator-mode server", () => {
    expect(launchLine({ spawnCommand: "claude", port: 8787 })).toBe(
      "clear; unset HERDR_ENV HERDR_PANE_ID HERDR_SOCKET_PATH HERDR_TAB_ID HERDR_WORKSPACE_ID HERDR_SESSION; "
      + "CORRAL_OPERATOR=1 CORRAL_URL=http://127.0.0.1:8787 claude remote-control --spawn same-dir --capacity 8",
    );
  });
});

describe("gatewaySettings", () => {
  it("allows and asks for the operator tools and denies nothing", () => {
    const raw = gatewaySettings({ dir: "/repo/path", name: "local", nodePath: "node" });
    const { permissions } = SettingsSchema.parse(JSON.parse(raw));
    expect(permissions.allow).toEqual(OPERATOR_ALLOW.map((t) => `mcp__corral__${t}`));
    expect(permissions.ask).toEqual(OPERATOR_ASK.map((t) => `mcp__corral__${t}`));
    expect(raw).not.toContain('"deny"');
  });
});

describe("writeGatewayFolder", () => {
  it("writes a folder whose hook runs with the name intact, and returns its real path", async () => {
    const dir = path.join(root, "my gateway");
    const real = await writeGatewayFolder({ dir, name: NAME, nodePath: process.execPath });
    expect(real).toBe(realpathSync(dir));
    expect(readFileSync(path.join(real, "CLAUDE.md"), "utf8")).toContain("dispatcher");
    expect(hookTitle(readFileSync(path.join(real, ".claude", "settings.json"), "utf8"))).toBe(`${NAME} · hi`);
  });

  it("rewrites the files on a name change", async () => {
    const dir = path.join(root, "gateway");
    await writeGatewayFolder({ dir, name: "old", nodePath: process.execPath });
    await writeGatewayFolder({ dir, name: "new", nodePath: process.execPath });
    expect(hookTitle(readFileSync(path.join(dir, ".claude", "settings.json"), "utf8"))).toBe("new · hi");
  });

  it("keeps the list of conversations the hook has named", async () => {
    const dir = path.join(root, "gateway");
    await writeGatewayFolder({ dir, name: "local", nodePath: process.execPath });
    writeFileSync(path.join(dir, ".claude", "titled"), "s1\n");
    await writeGatewayFolder({ dir, name: "local", nodePath: process.execPath });
    expect(readFileSync(path.join(dir, ".claude", "titled"), "utf8")).toBe("s1\n");
  });
});

describe("ensureGatewayGitignore", () => {
  const read = (): string => readFileSync(path.join(root, ".gitignore"), "utf8");

  it("creates the file and adds the line once", () => {
    ensureGatewayGitignore(root);
    ensureGatewayGitignore(root);
    expect(read()).toBe("/gateway*\n");
  });

  it("keeps other lines, also without a trailing newline", () => {
    writeFileSync(path.join(root, ".gitignore"), "a\nb");
    ensureGatewayGitignore(root);
    expect(read()).toBe("a\nb\n/gateway*\n");
  });

  it("throws a read error other than a missing file", () => {
    mkdirSync(path.join(root, ".gitignore"));
    expect(() => { ensureGatewayGitignore(root); }).toThrow(/EISDIR.*read/);
  });
});
