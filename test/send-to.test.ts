import { describe, expect, it } from "vitest";

import { sendToAddress } from "../shared/send-to.ts";

const caller = { env: "a-local", account: "me@example.com", local: true };
const target = { env: "b-local", account: "other@example.com", messagingSocket: "/tmp/cc-socks/1.sock" };

describe("sendToAddress", () => {
  it("gives the address of a session in another environment or another account", () => {
    expect(sendToAddress(caller, target)).toBe("uds:/tmp/cc-socks/1.sock");
    expect(sendToAddress(caller, { ...target, env: "a-local" })).toBe("uds:/tmp/cc-socks/1.sock");
    expect(sendToAddress(caller, { ...target, account: null })).toBe("uds:/tmp/cc-socks/1.sock");
  });

  it("gives none where the name works, where the socket is unknown, or to a remote caller", () => {
    expect(sendToAddress(caller, { ...target, env: "a-local", account: "me@example.com" })).toBeUndefined();
    expect(sendToAddress(caller, { ...target, env: "a-local", account: null })).toBeUndefined();
    expect(sendToAddress(caller, { ...target, messagingSocket: null })).toBeUndefined();
    expect(sendToAddress({ ...caller, local: false }, target)).toBeUndefined();
  });
});
