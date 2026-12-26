# 12. An operator session uses corral without a pane

Amends ADR-0002 §6 and ADR-0010 for operator sessions. Both stand for sessions in a pane.

## Context

The operator wants to see and start sessions from a phone. A Claude Code Remote Control server
gives conversations in the Claude app, but such a conversation has no pane and no card. ADR-0002
grants close rights by card membership, and ADR-0010 keeps a session from closing another card
because that is the operator's call. Here the operator is the one asking.

## Decision

- **Operator mode is explicit and has no identity.** An environment variable selects it; a missing
  pane never implies it. Every tool names its target.
- It may close and resume any session linked to a card, and may move any card into a closing
  column. Each of these, and starting a session, needs the operator's approval in the harness.
  Card creation, edits and reading do not.
- **corral supervises the gateway.** It starts the Remote Control server, restarts it and stops it,
  one per corral instance, under the account of one local environment. It is off by default.
- Text from the sessions of every account, screens included, may enter conversations of the
  gateway's account.

## Rationale

Card membership cannot authorise a caller that has no card. What authorises it is a person reading
a prompt that names the target, so the gated actions are explicit ask rules and name the card or
session in words. A server that acts later than it was asked also re-checks the target at that
moment.

Operator mode decides which tools are offered. It is not access control: the loopback API has none
(ADR-0009), and the approvals are harness rules, not something the server enforces.

One gateway reaches every account because the account that serves the conversations does not decide
which account a session runs under. The price is that one account stores text from all of them. The
operator accepted it; reads are not gated, since a prompt on every question would make the gateway
unusable.

corral runs the server because it already knows the environments and can tell its pane apart from
working sessions, so it can hide it and leave any other pane alone.

## Rejected alternatives

- **A folder with instructions and `curl` against the API.** No code, but allowing `curl` allows
  every route, so there is nothing to approve one action at a time.
- **corral's web UI on the phone.** Needs network access to an unauthenticated API and is not the
  Claude app.
- **Infer operator mode from a missing pane.** Every session started outside herdr would get tools
  that act on any card.
- **The operator starts and watches the server by hand.** It dies unnoticed exactly when the
  operator is away from the machine.
