// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState, type JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MessagePanel } from "../web/src/phone/MessagePanel";
import { panelLayout } from "../web/src/phone/panel-layout";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

interface Over {
  readonly enter?: boolean;
  readonly ready?: boolean;
  readonly armed?: boolean;
  readonly maxLift?: number;
}

function mount({ enter = true, ready = true, armed = false, maxLift = 100 }: Over = {}) {
  const spies = { onKey: vi.fn(), onSend: vi.fn(), onFold: vi.fn(), onDirect: vi.fn(), onCtrl: vi.fn() };
  const fieldRef = createRef<HTMLTextAreaElement>();
  function Host(): JSX.Element {
    const [text, setText] = useState("");
    const [lift, setLift] = useState(0);
    return (
      <MessagePanel
        text={text} onText={setText} enter={enter} ready={ready} ctrlArmed={armed}
        applicationCursorKeys={() => false} covered={300} lift={lift} maxLift={maxLift} onLift={setLift}
        fieldRef={fieldRef} panelRef={createRef<HTMLDivElement>()} {...spies}
      />
    );
  }
  render(<Host />);
  return spies;
}

const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
const type = (value: string) => { fireEvent.change(field(), { target: { value } }); };
const grip = () => screen.getByRole("button", { name: "Fold the message field" });
const panel = () => screen.getByTestId("message-panel");
const pointer = (name: string, clientY: number) => { fireEvent(grip(), new MouseEvent(name, { bubbles: true, clientY })); };

describe("MessagePanel field", () => {
  it("names the button Send or Insert, with the word visible for Insert", () => {
    mount();
    expect(screen.getByRole("button", { name: "Send" }).textContent).toBe("");
    cleanup();
    mount({ enter: false });
    expect(screen.getByRole("button", { name: "Insert" }).textContent).toBe("Insert");
  });

  it("cannot send an empty field or while the terminal is not ready", () => {
    mount();
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
    expect(send.disabled).toBe(true);
    type(" \n ");
    expect(send.disabled).toBe(true);
    type("go");
    expect(send.disabled).toBe(false);
    cleanup();
    mount({ ready: false });
    type("go");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    expect(field().value).toBe("go");
  });

  it("leaves Return to add a line", () => {
    const { onSend, onKey } = mount();
    type("one");
    expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(true);
    expect([onSend.mock.calls, onKey.mock.calls]).toEqual([[], []]);
  });

  it("sends a control character for the next one typed while ctrl is armed, and inserts nothing", () => {
    const { onKey } = mount({ armed: true });
    type("c");
    expect(onKey.mock.calls).toEqual([["\x03"]]);
    expect(field().value).toBe("");
  });
});

describe("MessagePanel keys", () => {
  it.each([
    ["Escape", "\x1b"], ["Tab", "\t"], ["Up arrow", "\x1b[A"], ["Down arrow", "\x1b[B"], ["Enter", "\r"],
  ])("sends %s without taking focus from the field", (name, seq) => {
    const { onKey } = mount();
    field().focus();
    const key = screen.getByRole("button", { name });
    expect(key.getAttribute("tabindex")).toBeNull();
    expect(fireEvent.pointerDown(key)).toBe(false);
    expect(onKey.mock.calls).toEqual([[seq]]);
    expect(document.activeElement).toBe(field());
  });

  it("arms ctrl, and sends ctrl arrows while armed", () => {
    const off = mount();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Ctrl" }));
    expect(off.onCtrl).toHaveBeenCalledWith(true);
    cleanup();
    const on = mount({ armed: true });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Up arrow" }));
    expect(on.onKey).toHaveBeenCalledWith("\x1b[1;5A");
  });

  it("switches to direct typing from the strip", () => {
    const { onDirect } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Type directly" }));
    expect(onDirect).toHaveBeenCalled();
  });
});

describe("MessagePanel grip", () => {
  it("folds on a tap", () => {
    const { onFold } = mount();
    pointer("pointerdown", 500);
    pointer("pointerup", 501);
    fireEvent.click(grip());
    expect(onFold).toHaveBeenCalledTimes(1);
  });

  it("moves on a drag, stays inside the visible area and does not fold", () => {
    const { onFold } = mount({ maxLift: 100 });
    expect(panel().style.bottom).toBe("308px");
    pointer("pointerdown", 500);
    pointer("pointermove", 460);
    expect(panel().style.bottom).toBe("348px");
    pointer("pointermove", 100);
    expect(panel().style.bottom).toBe("408px");
    pointer("pointermove", 900);
    expect(panel().style.bottom).toBe("308px");
    pointer("pointerup", 900);
    fireEvent.click(grip());
    expect(onFold).not.toHaveBeenCalled();
  });
});

describe("panelLayout", () => {
  const screenful = { rootHeight: 760, boxTop: 80, boxHeight: 680, viewport: null, contentBottom: 680, lift: 0 };
  const panel = { top: 602, height: 150 };

  it("slides just enough for the last line to clear the panel", () => {
    expect(panelLayout({ ...screenful, panel })).toEqual({ covered: 0, shift: 158, maxLift: 514 });
    expect(panelLayout({ ...screenful, panel, contentBottom: 400 }).shift).toBe(0);
  });

  it("does not slide when folded with no keyboard", () => {
    expect(panelLayout({ ...screenful, panel: null, contentBottom: 999 })).toEqual({ covered: 0, shift: 0, maxLift: 0 });
  });

  it("counts only the keyboard once the panel is dragged away", () => {
    const view = { height: 430, offsetTop: 0 };
    expect(panelLayout({ ...screenful, viewport: view, panel: { top: 272, height: 150 } }).shift).toBe(488);
    expect(panelLayout({ ...screenful, viewport: view, panel: { top: 172, height: 150 }, lift: 100 }).shift).toBe(330);
  });

  it("never slides more than what is covered", () => {
    expect(panelLayout({ ...screenful, panel, contentBottom: 2000 }).shift).toBe(158);
  });

  it("keeps a dragged panel under the header the browser scrolled down", () => {
    const at = { ...screenful, viewport: { height: 430, offsetTop: 100 }, panel: { top: 372, height: 150 } };
    expect(panelLayout(at).maxLift).toBe(530 - 180 - 150 - 16);
  });
});
