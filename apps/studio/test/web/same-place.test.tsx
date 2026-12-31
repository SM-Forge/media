// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PHONE, useSamePlace } from "../../src/web/phone.js";
import { phoneMedia } from "../../src/web/phone-media.js";

// A turned phone keeps what was at the top (PRD FR-UI-12). jsdom lays nothing
// out, so the ten lines here say themselves where they are: 100 px high on a
// phone held upright, 50 px on its side. test/layout turns a real browser.

const LINES = 10;
/** Where the page looks: just under its top edge. */
const EDGE = 72;

let phone: boolean;
let high: number;
let root: Root;
let part: HTMLElement;

const box = (top: number, height: number) =>
  ({ top, bottom: top + height, height, left: 0, width: 400 }) as DOMRect;

function Page() {
  useSamePlace();
  return (
    <main>
      {Array.from({ length: LINES }, (_, i) => (
        <p key={i}>
          <a href="#line">{i}</a>
        </p>
      ))}
    </main>
  );
}

function scroll(to: number) {
  part.scrollTop = to;
  part.dispatchEvent(new Event("scroll"));
}

function turnTo(width: number, height: number) {
  high = height;
  vi.stubGlobal("innerWidth", width);
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  phone = true;
  high = 100;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE && phone,
  }));
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<Page />));
  part = host.querySelector("main")!;
  part.getBoundingClientRect = () => box(0, 600);
  const lines = [...part.children] as HTMLElement[];
  lines.forEach((line, i) => {
    line.getBoundingClientRect = () => box(i * high - part.scrollTop, high);
    // The link covers its card from further down, so it is not at the edge.
    line.firstElementChild!.getBoundingClientRect = () =>
      box(i * high - part.scrollTop + high, 1);
  });
  document.elementFromPoint = (_x, y) =>
    lines[Math.floor((y + part.scrollTop) / high)]?.firstElementChild ?? part;
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  Reflect.deleteProperty(document, "elementFromPoint");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("the line at the top stays there when the phone is turned, and back", () => {
  scroll(230); // The edge is at 302: 2 % into the fourth line.
  turnTo(844, 50);
  expect(part.scrollTop).toBeCloseTo(150 + 1 - EDGE);
  // The lines get their height late: it is held until the turn is over.
  high = 60;
  vi.advanceTimersByTime(100);
  expect(part.scrollTop).toBeCloseTo(180 + 1.2 - EDGE);
  // A scroll that the turn itself makes is not a new place.
  scroll(0);
  vi.advanceTimersByTime(1000);
  expect(part.scrollTop).toBeCloseTo(180 + 1.2 - EDGE);
  turnTo(390, 100);
  expect(part.scrollTop).toBeCloseTo(230);
});

test("a page at its top stays at its top", () => {
  scroll(230);
  scroll(0);
  turnTo(844, 50);
  expect(part.scrollTop).toBe(0);
});

test("a keyboard that opens, or a line that is gone, moves nothing", () => {
  scroll(230);
  turnTo(390, 50); // As wide as before: only its height changed.
  expect(part.scrollTop).toBe(230);
  part.children[3]!.remove();
  turnTo(844, 50);
  expect(part.scrollTop).toBe(230);
});

test("a computer's window that gets wider scrolls nothing", () => {
  phone = false;
  scroll(230);
  turnTo(844, 50);
  expect(part.scrollTop).toBe(230);
});

test("the style sheets get the question for the name, and keep the others", () => {
  const rule = { params: "(--phone) and (height < 500px)" };
  phoneMedia.AtRule.media(rule);
  expect(rule.params).toBe(`${PHONE} and (height < 500px)`);
  const print = { params: "print" };
  phoneMedia.AtRule.media(print);
  expect(print.params).toBe("print");
});
