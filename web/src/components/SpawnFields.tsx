import { presetLabel } from "@shared/board-schema";
import type { JSX } from "react";

import type { SpawnForm } from "../lib/use-spawn-form";
import { SEND_TASK, SPAWN_MODELS } from "../lib/use-spawn-form";

interface Props {
  readonly form: SpawnForm;
  readonly hasSessions: boolean;
}

interface FieldProps {
  readonly form: SpawnForm;
  /** Names the select where no visible label of its own does. */
  readonly label?: string;
  /** Replaces the desktop look. */
  readonly className?: string;
}

const SELECT = "w-full bg-background border border-border rounded px-3 py-2 h-[38px] text-foreground text-sm";

const REMOTE_CONTROL_HINT = "Connects this session outward to claude.ai, so it's reachable from a phone.";

export function EnvSelect({ form, label, className = SELECT }: FieldProps): JSX.Element {
  return (
    <select
      className={className}
      aria-label={label}
      value={form.env}
      onChange={(e) => { form.chooseEnv(e.target.value); }}
    >
      {form.envs.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
    </select>
  );
}

export function TargetSelect({
  form, label, prefix = "", className = `${SELECT} disabled:opacity-50 disabled:cursor-not-allowed`,
}: FieldProps & { readonly prefix?: string }): JSX.Element {
  return (
    <>
      <select
        // Explicit colors override the native disabled greying, so dimming is spelled out (AssignToTaskModal.tsx:52).
        className={className}
        aria-label={label}
        value={form.target}
        onChange={(e) => { form.chooseTarget(e.target.value); }}
        disabled={form.targets.phase !== "ready" || form.noTargets}
      >
        {form.spaces.length > 0 && (
          <optgroup label="Existing spaces (join)">
            {form.spaces.map((s) => <option key={s.workspaceId} value={s.workspaceId}>{prefix}{s.label}</option>)}
          </optgroup>
        )}
        {form.newRepoOptions.length > 0 && (
          <optgroup label="New space from repo">
            {form.newRepoOptions.map((r) => <option key={r.name} value={`new:${r.name}`}>{prefix}＋ {r.name}</option>)}
          </optgroup>
        )}
      </select>
      {form.targets.phase === "loading" && (
        <p className="text-xs text-muted-foreground mt-1">Loading targets…</p>
      )}
      {form.targets.phase === "error" && (
        <p className="text-xs text-destructive mt-1">Could not load spawn targets — {form.targets.message}</p>
      )}
      {!form.envReachable && (
        <p className="text-xs text-destructive mt-1">corral cannot reach this environment right now, so its spaces are not listed.</p>
      )}
      {form.noTargets && form.envReachable && (
        <p className="text-xs text-muted-foreground mt-1">No spaces or configured repos for this env — add repos to its <span className="font-mono">environments.json</span> entry, or create a space in herdr.</p>
      )}
    </>
  );
}

export function ModelSelect({ form, label, className = SELECT }: FieldProps): JSX.Element {
  return (
    <select
      className={className}
      aria-label={label}
      value={form.model}
      onChange={(e) => { form.chooseModel(e.target.value); }}
    >
      {/* The same constant validates the remembered pick, so the two cannot drift. */}
      {SPAWN_MODELS.map((m) => <option key={m} value={m}>{m === "" ? "default" : m}</option>)}
    </select>
  );
}

export function StartCommandSelect({ form, label, className = SELECT }: FieldProps): JSX.Element {
  // No preview of the selected preset: its text is long and multi-line; the option's title holds it.
  const startCommandHint: JSX.Element = form.presets.length === 0
    ? <p className="text-xs text-muted-foreground mt-1">No start commands on this board — add them in Board settings → Start commands.</p>
    : <p className="text-xs text-muted-foreground mt-1">Edited in Board settings → Start commands.</p>;

  return (
    <>
      <select
        className={className}
        aria-label={label}
        // react-dom falls back to the FIRST option for an unknown value: keep "no command" first on desktop (test/spawn-form.test.tsx).
        value={form.sendsTask ? SEND_TASK : form.selectedPreset?.id ?? ""}
        onChange={(e) => { form.choosePreset(e.target.value === "" ? null : e.target.value); }}
      >
        {form.offersTask && <option value={SEND_TASK}>Send the task</option>}
        <option value="">{form.offersTask ? "No command" : "no command"}</option>
        {form.presets.map((p) => (
          // The full text is the hover title: the default is pre-selected, so the text behind the label is easy to miss.
          <option key={p.id} value={p.id} title={p.text}>{presetLabel(p)}</option>
        ))}
      </select>
      {startCommandHint}
    </>
  );
}

// The hint stays visible: a `title` never fires on touch, and a phone is the whole reason this toggle exists.
export function RemoteControlToggle({ form }: FieldProps): JSX.Element {
  return (
    <label className="flex items-start gap-2 cursor-pointer mt-3">
      <input type="checkbox" className="accent-success mt-0.5"
        checked={form.remoteControl}
        onChange={(e) => { form.setRemoteControl(e.target.checked); }} />
      <span>
        <span className="block text-sm text-foreground">Remote Control</span>
        <span className="block text-xs text-muted-foreground">{REMOTE_CONTROL_HINT}</span>
      </span>
    </label>
  );
}

/**
 * The spawn form's fields only. The submit button lives in TaskEditModal's footer — see useSpawnForm.
 */
export function SpawnFields({ form, hasSessions }: Props): JSX.Element {
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-3">
        {hasSessions
          ? "This card already has a session — this starts another one and links it too."
          : "Starts a Claude session and links it to this card."}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2.5">
        <div className="min-w-0">
          <label className="block text-xs text-muted-foreground mb-1">Environment</label>
          <EnvSelect form={form} />
        </div>

        <div className="min-w-0">
          <label className="block text-xs text-muted-foreground mb-1">Where it runs</label>
          <TargetSelect form={form} />
        </div>

        <div className="min-w-0">
          <label className="block text-xs text-muted-foreground mb-1">Model</label>
          <ModelSelect form={form} />
        </div>

        <div className="min-w-0">
          <label className="block text-xs text-muted-foreground mb-1">Start command</label>
          <StartCommandSelect form={form} />
        </div>
      </div>

      <p className="text-xs text-muted-foreground mt-3">Into an existing herdr space, or a new one from a repo in <span className="text-foreground/80 font-mono">environments.json</span>.</p>

      <RemoteControlToggle form={form} />
    </div>
  );
}
