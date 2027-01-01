# 14. corral hands out addresses across accounts and carries no messages

## Context

Claude Code delivers a message between two sessions on one machine through a local socket that each
session opens. It looks a recipient's name up only among sessions of the sender's own config dir, so
sessions of two accounts could not message each other, although delivery itself has no such limit.
corral already reads the files that hold each session's socket path, for every account it manages.

## Decision

corral shows a session the socket address of another local session in a different environment or
account. The sender passes it to Claude Code's own `SendMessage`. corral adds no sending tool,
carries no message text and keeps no log of messages.

An address is shown only between local environments. Two accounts on two machines stay out of reach.

## Rationale

Claude Code marks such a message as coming from another session, queues it while the recipient works
or waits for its operator, and records it in both transcripts. corral would have to rebuild each of
these to carry messages itself. A session also keeps one way to send, so it has nothing to choose
between.

The address is no secret: the socket is open only to the operating-system user who already owns every
session. Whether a message is accepted stays with the recipient's own settings.

The path comes from an undocumented file. If it disappears, the address stops being shown and nothing
else in corral changes.

## Rejected alternatives

**A corral tool that types into the recipient's terminal.** It would reach other machines, but the
text would arrive as if the operator had typed it.

**A corral tool that writes to the socket.** Sessions could use names, but corral would depend on an
undocumented message format and offer a second way to send.
