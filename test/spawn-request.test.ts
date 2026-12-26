import { describe, expect, it } from "vitest";

import { buildSpawnRequest, type SpawnFormState } from "../web/src/lib/spawn-request.ts";

const base: SpawnFormState = {
  env: "work-local", targetWorkspaceId: null, repo: "repo",
  model: null, remoteControl: false, startCommand: null,
};

describe("buildSpawnRequest", () => {
  it("omits every optional key at its default", () => {
    expect(buildSpawnRequest(base)).toEqual({ env: "work-local", targetWorkspaceId: null, repo: "repo", spawnedBy: "operator" });
  });

  it("sends the start command", () => {
    expect(buildSpawnRequest({ ...base, startCommand: "/plan" }))
      .toEqual({ env: "work-local", targetWorkspaceId: null, repo: "repo", startCommand: "/plan", spawnedBy: "operator" });
  });

  it("still sends model and remoteControl when set", () => {
    expect(buildSpawnRequest({ ...base, model: "opus", remoteControl: true }))
      .toEqual({ env: "work-local", targetWorkspaceId: null, repo: "repo", model: "opus", remoteControl: true, spawnedBy: "operator" });
  });

  it("omits a blank preset's text — the stored shape allows one, the route does not", () => {
    expect(buildSpawnRequest({ ...base, startCommand: "" }))
      .toEqual({ env: "work-local", targetWorkspaceId: null, repo: "repo", spawnedBy: "operator" });
  });

  it("always sends spawnedBy: \"operator\" — the web UI is the operator", () => {
    expect(buildSpawnRequest(base).spawnedBy).toBe("operator");
  });
});

describe("buildSpawnRequest with a brief", () => {
  it("sends the brief and never a start command with it", () => {
    expect(buildSpawnRequest({ ...base, brief: "Суп\n\nсварить", startCommand: "/plan" }))
      .toEqual({ env: "work-local", targetWorkspaceId: null, repo: "repo", brief: "Суп\n\nсварить", spawnedBy: "operator" });
  });
});
