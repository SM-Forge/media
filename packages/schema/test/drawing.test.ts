import { describe, expect, test } from "vitest";
import {
  checkDrawing,
  groundsFor,
  MAX_SHAPES,
  MAX_SVG,
  nodesOf,
  readSvg,
  UnreadableDrawing,
  writeSvg,
  type Drawing,
} from "../src/index.js";

// V12-27 (ADR-M14): only known shapes and colours get through, and what a
// drawing writes is in the script.

const svg = (inside: string) => `<svg viewBox="0 0 1080 1920">${inside}</svg>`;
const BOX = '<rect id="box" x="1" y="2" width="30" height="40" fill="#fff"/>';

describe("reading a drawing", () => {
  test("shapes, gradients and references come through, and read back the same", () => {
    const { root, shapes, refused } = readSvg(
      svg(
        `<!-- a note --><defs><linearGradient id="g" x1="0" x2="1"><stop offset="50%" stop-color="rgb(1, 2, 3)"/></linearGradient></defs>
           <g data-depth="0.5" transform="translate(10 20) rotate(-5)"><path d="M0 0C1 2 3 4 5 6Z" fill="url(#g)" stroke='red'/></g>
           <text font-size="40" font-family="JetBrains Mono, monospace">a &amp; b &#60; <tspan>c</tspan></text>`,
      ),
    );
    expect(refused).toEqual([]);
    expect(shapes).toBe(2);
    const text = writeSvg(root);
    expect(text).toContain('fill="url(#g)"');
    expect(text).toContain('font-family="mono"');
    expect(text).toContain("a &#38; b &#60; ");
    expect(writeSvg(readSvg(text).root)).toBe(text);
  });

  test.each([
    ["a script", "<script>alert(1)</script>", "<script>"],
    ["a script in a group", "<g><script>x</script></g>", "<script>"],
    [
      "an image",
      '<image href="https://example.com/a.png" width="9"/>',
      "<image>",
    ],
    [
      "a page inside",
      '<foreignObject><iframe src="x"/></foreignObject>',
      "<foreignObject>",
    ],
    ["a style sheet", "<style>* { fill: red }</style>", "<style>"],
    ["an svg in the svg", svg(BOX), "<svg>"],
    ["an animation", '<animate attributeName="x"/>', "<animate>"],
    ["a handler", '<rect width="9" onclick="x()"/>', "onclick on <rect>"],
    ["a style", '<rect style="fill:red"/>', "style on <rect>"],
    ["a link", '<rect href="#a"/>', "href on <rect>"],
    [
      "an address as a colour",
      '<rect fill="url(https://example.com/a)"/>',
      "fill on <rect>",
    ],
    ["an address as a mask", '<g mask="url(//x)"/>', "mask on <g>"],
    ["an expression as a number", '<rect x="calc(1px)"/>', "x on <rect>"],
    ["a variable as a colour", '<rect fill="var(--a)"/>', "fill on <rect>"],
    ["letters in a path", '<path d="M0 0 javascript"/>', "d on <path>"],
    ["loose text", "hello", "text outside a <text> element"],
  ])("%s is left out and named", (_, inside, name) => {
    const { root, refused } = readSvg(svg(BOX + inside));
    expect(refused).toContain(name);
    expect(writeSvg(root)).not.toMatch(
      /script|https?:|onclick|style|href|calc|var\(|javascript|hello|animate/,
    );
    expect([...nodesOf(root)].some((n) => n.attrs.id === "box")).toBe(true);
  });

  test.each([
    ["nothing", "", "is empty"],
    ["another root", "<div/>", "starts with <div>"],
    ["two roots", svg(BOX) + svg(BOX), "more than one root"],
    ["an element left open", "<svg><g></svg>", "closes </svg> where <g>"],
    ["an end that is missing", "<svg><g>", "never closes <g>"],
    ["broken marks", '<svg><rect x="1></svg>', "not well-formed"],
    ["too much text", svg(" ".repeat(MAX_SVG)), `at most ${MAX_SVG}`],
    [
      "too many shapes",
      svg("<path/>".repeat(MAX_SHAPES + 1)),
      `more than ${MAX_SHAPES} shapes`,
    ],
    ["too deep", svg("<g>".repeat(40) + "</g>".repeat(40)), "nested deeper"],
  ])("%s cannot be read", (_, source, why) => {
    expect(() => readSvg(source)).toThrow(UnreadableDrawing);
    expect(() => readSvg(source)).toThrow(why);
  });
});

describe("a hostile text is read in one pass", () => {
  const n = 9000;
  test.each([
    ["transforms", `<g transform="${"scale(1) ".repeat(n)}x"/>`],
    ["spaces in a transform", `<g transform="scale(1)${" ".repeat(n * 8)}x"/>`],
    ["a long number", `<rect x="${"1".repeat(n * 8)}x"/>`],
    ["spaces in a tag", `<rect ${" ".repeat(n * 8)}x/>`],
    ["a long name", `<rect ${"a".repeat(n * 8)}/>`],
    ["comments left open", "<!--".repeat(n * 2)],
    ["tags left open", "<g a".repeat(n * 2)],
    ["quotes left open", `<g ${"a='1' ".repeat(n)}"`],
  ])("%s", (_, inside) => {
    const started = performance.now();
    try {
      readSvg(svg(inside));
    } catch (error) {
      expect(error).toBeInstanceOf(UnreadableDrawing);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("a comment holds anything, and attributes are whole", () => {
    expect(readSvg(svg(`<!-- <script> " -->${BOX}`)).refused).toEqual([]);
    expect(() => readSvg("<svg><rect x=1/></svg>")).toThrow("well-formed");
    expect(() => readSvg("<svg><g></g x='1'></svg>")).toThrow("well-formed");
  });
});

const drawing = (over: Partial<Drawing> = {}): Drawing => ({
  idea: "A box.",
  ground: "night",
  light: "#ffffff",
  svg: svg(BOX),
  moves: [],
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
  ...over,
});
const check = (d: Drawing) =>
  checkDrawing(d, {
    text: "In 1996 the box broke.",
    figures: new Set(["1996"]),
    side: "dark",
  });
const now = { on: null, delayMs: 0, forMs: 100 };
const move = {
  id: "box",
  prop: "x" as const,
  from: 0,
  to: 9,
  ease: "out" as const,
  ...now,
};

describe("checking a drawing", () => {
  test("one that follows the rules comes back as it is", () => {
    const d = drawing({
      svg: svg(`${BOX}<text font-size="60">1996</text>`),
      moves: [{ ...move, on: "broke" }],
      loops: [{ id: "box", prop: "y", amount: 3, everyMs: 900 }],
      finish: [{ id: "box", kind: "glow", amount: 9 }],
      words: [{ text: "1996", y: 400, size: 200, style: "slam", ...now }],
    });
    expect(check(d)).toEqual({ drawing: d, problems: [] });
  });

  test("a number the script does not say is left out, in the svg and in the words", () => {
    const { drawing: d, problems } = check(
      drawing({
        svg: svg(
          `${BOX}<g><text font-size="60">£<tspan>2,300</tspan></text></g>`,
        ),
        words: [{ text: "50 FEET", y: 1, size: 90, style: "slam", ...now }],
      }),
    );
    expect(d.svg).not.toContain("2,300");
    expect(d.words).toEqual([]);
    expect(problems.join("\n")).toMatch(/2300[\s\S]*50 FEET/);
  });

  test("text is measured as it is seen, with the scale of its groups", () => {
    const small = (attrs: string, inside: string) =>
      check(drawing({ svg: svg(`${BOX}<g ${attrs}>${inside}</g>`) })).problems;
    const text = '<text font-size="40">hello</text>';
    expect(small("", text)).toEqual([]);
    expect(small('transform="scale(0.5)"', text)[0]).toContain("20 px");
    expect(small('transform="matrix(0.5 0 0 0.5 0 0)"', text)).toHaveLength(1);
    expect(small("", "<text>hello</text>")[0]).toContain("too small");
    expect(small('font-size="44"', "<text>hello</text>")).toEqual([]);
    expect(
      small(
        "",
        '<text font-size="40">a<tspan font-size="12">b</tspan></text>',
      )[0],
    ).toContain("12 px");
  });

  test("what moves is there, and every beat waits for a spoken word", () => {
    const { drawing: d, problems } = check(
      drawing({
        moves: [
          { ...move, id: "gone" },
          { ...move, on: "exploded" },
          { ...move, on: "box" },
        ],
        loops: [{ id: "gone", prop: "x", amount: 1, everyMs: 1 }],
        finish: [{ id: "gone", kind: "soft", amount: 1 }],
        particles: [
          {
            kind: "dust",
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            colour: "#ffffff",
            count: 3,
            ...now,
            on: "nowhere",
          },
        ],
        camera: [{ x: 1, y: 1, zoom: 1, shake: 0, ...now, on: "never" }],
      }),
    );
    expect(d).toMatchObject({
      moves: [{ on: "box" }],
      loops: [],
      finish: [],
      particles: [],
      camera: [],
    });
    expect(problems).toHaveLength(6);
  });

  test("an id is used once, and a reference points to something", () => {
    const { drawing: d, problems } = check(
      drawing({
        svg: svg(`${BOX}<circle id="box" r="9" fill="url(#none)"/>`),
      }),
    );
    expect(problems).toEqual([
      "the id box is used twice",
      "fill points to #none, which is not in the svg",
    ]);
    expect(d.svg).toContain('<circle r="9"/>');
  });

  test("the ground is on the side of the scene", () => {
    expect(groundsFor("light")).toEqual(["look", "paper", "day"]);
    const { drawing: d, problems } = check(drawing({ ground: "paper" }));
    expect(d.ground).toBe("look");
    expect(problems[0]).toContain("night");
  });

  test("a drawing with nothing left to see is refused", () => {
    expect(() =>
      check(drawing({ svg: svg('<text font-size="9">tiny</text>') })),
    ).toThrow("no shape left");
  });
});
