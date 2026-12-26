# 13. A phone gets its own shell

## Context

corral was laid out for a desktop. On a phone the page was wider than the screen, so the card
dialog, the spawn form and the terminal opened partly off it. What a phone is used for is narrower:
see what the sessions are doing, answer the ones that wait, start new ones.

## Decision

A narrow screen gets its own shell inside the same web app, with its own navigation and screens. The
terminal connection, the spawn logic, the card editor, the data stream and the API client are shared
with the desktop.

A message written on the phone is submitted only when the session's state is known to be safe.
In every other case, including no data, the text is inserted and pressing Enter is left to the
operator.

## Rationale

The phone screens differ enough from the desktop board that one set of responsive components would
hold two layouts and let a change to either break the other. The cost is accepted: a board feature
sometimes needs adding in two places, and some are on the desktop only.

The submit rule is an allow-list because the two mistakes are not equal. A wrongly withheld Enter
costs one tap. A wrongly sent one can confirm the highlighted answer of a permission prompt. A known
state can still be a little old; that risk is accepted.

## Rejected alternatives

**Make the desktop components responsive.** Less new code, but both layouts would live in the same
files.

**A separate phone app.** It would repeat the terminal and the data layer.

**Always press Enter.** One less tap, at the risk of approving something nobody read.
