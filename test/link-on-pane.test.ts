import { describe, expect, it } from "vitest";

import { link } from "./fixtures/phone";
import { linkOnPane } from "../web/src/lib/session-live";

const base = link("p1");
const ended = { ...base, sessionId: "sid-old", live: { ...base.live!, detached: true } };
const running = { ...base, sessionId: "sid-new" };
const find = (links: (typeof base)[], sessionId: string | null) => linkOnPane(links, "laptop", "p1", sessionId)?.sessionId;

describe("linkOnPane", () => {
  it("prefers the running link over an ended one on the same pane", () => {
    expect(find([ended, running], "sid-old")).toBe("sid-new");
  });

  it("without a running one takes only the link of the asked session", () => {
    expect(find([ended], "sid-old")).toBe("sid-old");
    expect(find([ended], null)).toBeUndefined();
    expect(find([ended], "sid-new")).toBeUndefined();
  });

  it("ignores other panes", () => {
    expect(linkOnPane([running], "laptop", "p2", null)).toBeUndefined();
  });
});
