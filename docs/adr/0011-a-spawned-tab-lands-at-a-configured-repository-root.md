# 11. A spawned tab lands at a configured repository root

Supersedes ADR-0004 §1 and §3 on the landing directory. The rest of ADR-0004 stands.

## Context

ADR-0004 gave an omitted `repo` the meaning "continue where I am", taking the directory from
the joined workspace's existing panes. But sessions in one workspace do not share a
directory, so "the panes' directory" is a set, not a value.

## Decision

An omitted `repo` means the repository, not the directory. The join path resolves from
configuration — a named `repo`'s path, else the repository matching the workspace label,
else the one directory the panes agree on — and **refuses rather than choose** when none
of those answers.

## Rationale

A spawn cannot survive Claude Code's folder-trust prompt: the brief is consumed before the
session exists, so a pane that fails to start loses the handoff with no retry. A refusal
costs one call; a mislanding costs the handoff. The guarantee is determinism, not trust —
where no configured path is reachable corral still accepts the panes' agreed directory.

## Rejected alternatives

**Inherit the spawning session's directory.** A fresh worktree has no trust record either,
so it reproduces the failure for the handoff it was meant to improve.

**Make `repo` mandatory.** Breaks the browser's join flow, which names a workspace.
