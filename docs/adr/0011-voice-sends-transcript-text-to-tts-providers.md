# 11. Voice sends transcript text to TTS providers, for opted-in sessions, from environment-only keys

## Context

Until now nothing corral did put the content of a session on the wire to a third party. corral reads
transcripts, recaps and statuslines, but its outbound traffic was ssh to the operator's own hosts and,
optionally, one bodiless request to GitHub (ADR 0006). The README's "Outbound traffic is nameable"
bullet says as much, and operators rely on it.

Voice reads a finished turn aloud, or announces that a session is blocked, so the operator can look
away from the board. A spoken turn needs two things only a hosted service supplies well: a rewrite of
a markdown reply into something listenable, and a synthesised voice. Both mean sending the text to
OpenRouter (rewrite, and optionally speech) and/or Soniox (speech). That is a new trust boundary of a
different kind from ssh: the payload is the substance of the operator's work — the prompt they typed
and what Claude answered — and the destination is a company the operator may have no agreement with.

Two facts about corral's own storage decide how credentials may be held. The board store under
`CORRAL_HOME` (or `BOARD_DATA_DIR`) is a git repository that corral auto-commits, and `git add -A`
sweeps up anything written there. Any file corral writes in that directory is one `git push` away from
a remote.

## Decision

**Voice is off until the operator makes three separate choices, and what it sends is the turn being
spoken, never a transcript window.**

1. **Opt-in per session.** A master switch and a per-session toggle must both be on. The opt-in
   follows the terminal, not the session id: a session started in a toggled terminal, for example
   after `/clear`, is read too without a new toggle. A terminal nobody toggled is never read for
   voice and never sent anywhere. Both settings default to off and are
   persisted (settings only, never a secret).
2. **Only while a corral browser tab is open.** With no tab there is nobody to listen, so a turn that
   finishes then is neither summarised nor synthesised, and it is not spoken later when a tab opens.
   Turning voice off cancels work in flight, and closing the last tab prevents any further provider
   call for that turn.
3. **A key per provider, from the environment.** `OPENROUTER_API_KEY` and `SONIOX_API_KEY`. With neither set,
   corral sends nothing and the text goes to the browser's own speech synthesis. That prefers a voice
   the browser reports as local, but a browser with only network-backed voices may send the text to
   its own vendor, and corral cannot prevent that.

What leaves, by mode: in *summary* mode, the turn's prompt and the session's final reply go to
OpenRouter for rewriting, and the rewrite goes to the speech provider; in *verbatim* mode the reply
alone, as spoken, goes to the speech provider. Summary is the default and needs an OpenRouter key;
without one, or when the rewrite fails, it degrades to verbatim, so the reply goes to the speech
provider as it is. Every spoken turn is prefixed with the session's short name. A blocked session
sends a fixed phrase containing that name; what it is waiting for is never sent to any provider. Text
from remote environments is included: it is read over the existing ssh connection and then leaves
from the corral host like any other.

**Keys are never written to a file by corral.** They are read from the environment and live in
process memory. Error text is scrubbed of them before it is logged or shown. The settings file holds
no secret.

**A failed provider degrades to browser speech and says so.** A bad key, an unserved model id, a
timeout or an HTTP error never silences the turn and never retries against a different destination;
the entry records why it fell back. The summary step degrades to verbatim in the same way.

**The recap sweep default moved from 60 s to 30 s, for every environment.** Voice needs a finished
turn noticed promptly on remote environments too, and the sweep is what sees them.

## Rationale

The line to hold is that **corral should never send session content anywhere the operator did not
name**. Per-session opt-in, plus a master switch, plus a key the operator had to supply, makes each
disclosure a decision with a visible control and not a side effect of running corral. Sending only the
turn being spoken, rather than a transcript window, keeps the payload to what the operator is about
to hear, plus the prompt that Summary needs for context.

Keys are environment-only because the board directory is auto-committed. A key typed into a settings
file or the UI and stored beside the boards would be committed within seconds, and from there it is one
mistaken remote away from public. The environment is the one place corral already reads secrets-shaped
configuration without owning a copy. The cost is that the operator edits their launch environment
rather than a form; for a key that is set once, that is cheap.

Gating on an open tab is a privacy property as much as a courtesy: audio nobody hears is content sent
for nothing.

Degrading to browser speech adds no destination corral chose. A voice that goes silent
on an API error would be indistinguishable from a session that had nothing to say.

## Rejected alternatives

**A Claude Stop-hook relay.** A hook in each session could post the finished turn to corral, which
would be prompt and cheap. It was rejected because the hook is registered per config directory and
runs for every session there, so it would push every session's turn to corral and leave the opt-in to
a filter in each operator's hook script, and a remote session would need a path back to corral's
loopback API that ADR 0009 deliberately does not provide.

**Server-side playback.** Playing the audio on the corral host would need no browser. It was rejected
because the listener is rarely at the corral host, and because "no tab open means no sending" has no
equivalent: a server cannot tell whether anyone is within earshot.

**A settings file or UI field for the keys.** The ordinary place for a credential. Rejected for the
auto-commit reason above; a gitignore entry would be one more thing to forget, and the failure is not
reversible once pushed.

**A voice-only remote transcript reader.** Remote environments are only noticed at the recap sweep's
interval, which was 60 s. A dedicated faster reader for voice would have been a second writer and a
second ssh round per session on those hosts. Moving the shared sweep to 30 s costs every environment a
little more polling and adds no new mechanism.
