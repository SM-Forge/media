import { DEFAULT_POSTING, type PostingSettings } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  lookAgainMs,
  nextMove,
  PREPARE_MS,
  wanted,
  type Doing,
  type Remote,
  type SendingPost,
} from "../src/domain/sending.js";

// The one rule of what happens next to a post (PRD FR-PO-5 to FR-PO-7).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2027, 0, 6, 18);
type Rules = PostingSettings & { stopped: boolean; wentOnAt?: number };
const RULES: Rules = { ...DEFAULT_POSTING, before: "nothing", stopped: false };
const base: SendingPost = {
  state: "planned",
  posted: false,
  plannedAt: NOW + 5 * HOUR,
  approved: false,
  problem: null,
  early: true,
  prepareMs: PREPARE_MS,
  remote: null,
  remoteAt: null,
  sameTexts: true,
  sameLabel: true,
  doing: null,
  lookedAt: null,
  retryAt: null,
  coverDue: false,
  alive: true,
  clear: true,
};
const move = (p: Partial<SendingPost>, rules: Partial<Rules> = {}) => {
  const m = nextMove({ ...base, ...p }, { ...RULES, ...rules }, NOW);
  return m.type === "call" ? m.call : m.type;
};
const at = (ms: number) => ({ plannedAt: NOW + ms, remoteAt: NOW + ms });
/** YouTube has it, for its hour. */
const there = { remote: "scheduled", ...at(5 * HOUR) } as const;

describe("what comes next", () => {
  const table: [string, Partial<SendingPost>, string][] = [
    ["YouTube gets it early", {}, "start"],
    [
      "TikTok waits until the hour",
      { early: false, prepareMs: 0, ...at(1) },
      "none",
    ],
    [
      "TikTok starts at its hour",
      { early: false, prepareMs: 0, ...at(0) },
      "start",
    ],
    ["Meta waits for the hour", { early: false }, "none"],
    ["and get it shortly before", { early: false, ...at(3 * MINUTE) }, "start"],
    ["late, it still goes out", { early: false, ...at(-2 * HOUR) }, "start"],
    ["too late, the owner decides", { early: false, ...at(-4 * HOUR) }, "ask"],
    [
      "a wait changes nothing there",
      { ...at(-4 * HOUR), retryAt: NOW + 1 },
      "ask",
    ],
    ["not in an archived channel", { ...at(-4 * HOUR), alive: false }, "none"],
    ["a limit is waited for", { retryAt: NOW + HOUR }, "none"],
    ["what is prepared is looked at", { remote: "film" }, "look"],
    ["the hour comes once the film is there", { remote: "ready" }, "schedule"],
    [
      "not one that may pass on the way",
      { remote: "ready", ...at(MINUTE) },
      "none",
    ],
    [
      "prepared, it goes online at the hour",
      { early: false, remote: "ready", ...at(0) },
      "publish",
    ],
    [
      "and not before",
      { early: false, remote: "ready", ...at(MINUTE) },
      "none",
    ],
    [
      "moved away, it is prepared again later",
      { early: false, remote: "ready" },
      "forget",
    ],
    [
      "an old text is not published",
      { early: false, remote: "ready", ...at(0), sameTexts: false },
      "forget",
    ],
    [
      "nor one with another label",
      { early: false, remote: "ready", ...at(0), sameLabel: false },
      "forget",
    ],
    [
      "nor one with another label on YouTube",
      { remote: "ready", sameLabel: false },
      "take_back",
    ],
    ["nor on YouTube", { remote: "ready", sameTexts: false }, "take_back"],
    ["what YouTube has stays", there, "none"],
    ["its cover follows", { ...there, coverDue: true }, "cover"],
    [
      "also when it is out",
      { remote: "online", posted: true, coverDue: true },
      "cover",
    ],
    ["a move follows", { ...there, remoteAt: NOW + HOUR }, "schedule"],
    ["a new text follows", { ...there, sameTexts: false }, "schedule"],
    [
      "another label needs another video",
      { ...there, sameLabel: false },
      "take_back",
    ],
    [
      "a new text just before the hour",
      { ...there, ...at(MINUTE), sameTexts: false },
      "take_back",
    ],
    [
      "a move to the next minute",
      { ...there, plannedAt: NOW + MINUTE },
      "none",
    ],
    [
      "moved after its hour there: look first",
      { ...there, remoteAt: NOW - 1 },
      "look",
    ],
    [
      "and then move",
      { ...there, remoteAt: NOW - 1, lookedAt: NOW },
      "schedule",
    ],
    ["at the hour it is looked for", { ...there, ...at(0) }, "look"],
    ["again", { ...there, ...at(0), lookedAt: NOW }, "look"],
    ["YouTube is behind", { ...there, ...at(-HOUR), lookedAt: NOW }, "publish"],
    ["post it now", { ...there, plannedAt: NOW }, "publish"],
    ["an hour that is not known", { ...there, remoteAt: null }, "look"],
    ["what is out is out", { remote: "online", posted: true }, "none"],
    ["a stopped one with nothing there", { state: "stopped" }, "none"],
    [
      "nobody knows: the video is kept",
      { state: "ask", problem: "unsure", remote: "ready" },
      "none",
    ],
    [
      "a take-back that waits",
      { ...there, state: "stopped", retryAt: NOW + 1 },
      "none",
    ],
    [
      "stopped, with an hour there",
      { ...there, state: "stopped" },
      "take_back",
    ],
    [
      "stopped after its hour there: look first",
      { ...there, ...at(-HOUR), state: "stopped" },
      "look",
    ],
    [
      "and first again, some time later",
      { ...there, ...at(-HOUR), state: "stopped", lookedAt: NOW - 2 * MINUTE },
      "look",
    ],
    [
      "seen that it is hidden, it comes back",
      { ...there, ...at(-HOUR), state: "stopped", lookedAt: NOW },
      "take_back",
    ],
    [
      "the owner posted it, at an hour that is not known",
      { ...there, remoteAt: null, posted: true },
      "look",
    ],
    ["stopped, prepared", { state: "stopped", remote: "ready" }, "take_back"],
    ["stopped, on its way there", { state: "stopped", remote: "film" }, "look"],
    [
      "stopped, where nobody can see it",
      { state: "stopped", remote: "ready", early: false },
      "forget",
    ],
    ["a cut start left nothing", { doing: "start" }, "start"],
    ["a cover is no post", { ...there, doing: "cover" }, "none"],
  ];
  test.each(table)("%s", (_, post, expected) => {
    expect(move(post)).toBe(expected);
  });

  test("a missing answer comes before all else", () => {
    for (const doing of ["publish", "schedule", "take_back"] as const)
      for (const state of ["planned", "stopped", "ask"] as const) {
        expect(move({ doing, state, remote: "ready" })).toBe("look");
        expect(move({ doing, state, retryAt: NOW + 1 })).toBe("none");
      }
  });

  test("with a limit of no hours, the minute after the hour is not late", () => {
    const post = { early: false, ...at(-5 * MINUTE) };
    expect(move(post, { lateHours: 0 })).toBe("start");
    expect(move({ ...post, ...at(-HOUR) }, { lateHours: 0 })).toBe("ask");
  });

  test("before a yes nothing is sent, after it all goes on", () => {
    expect(move({}, { before: "yes" })).toBe("none");
    expect(move({ approved: true }, { before: "yes" })).toBe("start");
  });

  // ADR-M25: letting it go on sends nothing by itself that was due meanwhile.
  test("an hour that passed during a Stop is asked about, one to come is kept", () => {
    const ended = { wentOnAt: NOW - MINUTE };
    expect(move(at(-2 * MINUTE), ended)).toBe("ask");
    expect(move(at(-2 * MINUTE), { ...ended, stopped: true })).toBe("none");
    expect(move(at(-2 * MINUTE), { ...ended, paused: true })).toBe("none");
    expect(move(at(-2 * MINUTE))).toBe("start");
    // Given its hour after the Stop: also "Post it now".
    expect(move(at(0), ended)).toBe("start");
  });

  // The Stop could not get it back, and then the owner moved it.
  test("also of one that YouTube still has, unless it may be out there", () => {
    const ended = { wentOnAt: NOW - MINUTE };
    const post = { ...there, plannedAt: NOW - 6 * MINUTE };
    expect(move({ ...post, remoteAt: NOW + 9 * MINUTE }, ended)).toBe("ask");
    const past = { ...post, remoteAt: NOW - 6 * MINUTE };
    expect(move(past, ended)).toBe("look");
    expect(move({ ...past, retryAt: NOW + 1 }, ended)).toBe("none");
    expect(move({ ...past, lookedAt: NOW - 1 }, ended)).toBe("ask");
    // An old look says nothing, also if its hour there is not known.
    const unknown = { ...post, remoteAt: null, lookedAt: NOW - 5 * MINUTE };
    expect(move(unknown, ended)).toBe("look");
    expect(move({ ...post, remoteAt: NOW + 9 * MINUTE })).toBe("publish");
  });

  // Whatever the state, the hour and the past are: a Stop is a Stop.
  test("nothing goes out that is not wanted", () => {
    const remotes: (Remote | null)[] = [
      null,
      "film",
      "ready",
      "scheduled",
      "online",
    ];
    const doings: (Doing | null)[] = [
      null,
      "start",
      "publish",
      "schedule",
      "take_back",
      "cover",
    ];
    const reasons: [Partial<SendingPost>, Partial<Rules>][] = [
      [{ state: "stopped" }, {}],
      [{ state: "ask" }, {}],
      [{ state: "failed" }, {}],
      [{ state: "hand" }, {}],
      [{ posted: true }, {}],
      [{ alive: false }, {}],
      [{ clear: false }, {}],
      [{}, { stopped: true }],
      [{}, { paused: true }],
      [{}, { before: "yes" }],
    ];
    let n = 0;
    for (const early of [true, false])
      for (const remote of remotes)
        for (const doing of doings)
          for (const ms of [-5 * HOUR, -HOUR, 0, MINUTE, HOUR])
            for (const sameTexts of [true, false])
              for (const [post, rules] of reasons) {
                const p = {
                  ...base,
                  early,
                  remote,
                  doing,
                  sameTexts,
                  ...at(ms),
                  ...post,
                };
                const all = { ...RULES, ...rules };
                expect(wanted(p, all)).toBe(false);
                const m = nextMove(p, all, NOW);
                n += 1;
                if (m.type === "call")
                  expect(["look", "take_back"]).toContain(m.call);
                // It may be online: nothing there is deleted unseen.
                if (remote === "scheduled" && ms <= 0)
                  expect(m).not.toEqual({ type: "call", call: "take_back" });
              }
    expect(n).toBe(2 * 5 * 6 * 5 * 2 * 10);
  });
});

test("a question that is counted is asked less and less (ADR-M33)", () => {
  const looks = (until: number) => {
    let n = 0;
    for (let at = 0; at < until; at += lookAgainMs(at)) n += 1;
    return n;
  };
  expect(lookAgainMs(0)).toBe(20_000);
  expect(lookAgainMs(90_000)).toBe(180_000);
  expect(lookAgainMs(2 * HOUR)).toBe(15 * MINUTE);
  expect(looks(5 * MINUTE)).toBe(4);
  expect(looks(3 * HOUR)).toBeLessThan(20);
  expect(looks(10 * 24 * HOUR) - looks(9 * 24 * HOUR)).toBe(4);
});
