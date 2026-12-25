/* global process, console, URL */
// V12-26: the countries of map@1, as plain shapes (src/countries.ts).
// Source: Natural Earth 1:50m "Admin 0 – Countries", public domain.
//   curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson
//   node scripts/map.mjs < ne_50m_admin_0_countries.geojson
import { writeFile } from "node:fs/promises";
import { json } from "node:stream/consumers";

/** The world is 20 000 wide, so whole numbers are fine enough. */
const WIDTH = 20_000;
const TOLERANCE = 3.4;
const SMALLEST = 260;
const TOP_LAT = 84;

const rad = (deg) => (deg * Math.PI) / 180;
const miller = (lat) => 1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * rad(lat)));
const scale = WIDTH / (2 * Math.PI);
const project = ([lon, lat]) => [
  Math.round((rad(lon) + Math.PI) * scale),
  Math.round((miller(TOP_LAT) - miller(Math.min(lat, TOP_LAT))) * scale),
];

/** Douglas–Peucker: the points that matter for the outline. */
function simplify(points) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const length = Math.hypot(bx - ax, by - ay);
    let far = 0;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const [x, y] = points[i];
      const d =
        length === 0
          ? Math.hypot(x - ax, y - ay)
          : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length;
      if (d > far) [far, at] = [d, i];
    }
    if (far > TOLERANCE) {
      keep.add(at);
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}
const area = (ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => {
      const [nx, ny] = ring[(i + 1) % ring.length];
      return sum + x * ny - nx * y;
    }, 0),
  ) / 2;
const path = (ring) => {
  let [px, py] = ring[0];
  let d = `M${px} ${py}l`;
  for (const [x, y] of ring.slice(1, -1)) {
    d += `${x - px} ${y - py} `;
    [px, py] = [x, y];
  }
  return `${d.trim().replaceAll(" -", "-")}z`;
};

const { features } = await json(process.stdin);
const countries = {};
let others = "";
for (const { properties: p, geometry } of features) {
  if (p.CONTINENT === "Antarctica") continue;
  const polygons =
    geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const rings = polygons
    .map(([outer]) => outer.map(project))
    .sort((a, b) => area(b) - area(a));
  const shapes = rings
    .filter((r, i) => i === 0 || area(r) > SMALLEST)
    .map(simplify)
    .filter((r) => r.length > 3);
  // A country too small for a shape keeps its place: a dot marks it.
  const d = shapes.map(path).join("");
  const code = p.ISO_A2_EH;
  if (!/^[A-Z]{2}$/.test(code) || countries[code]) {
    others += d;
    continue;
  }
  const xs = rings[0].map(([x]) => x);
  const ys = rings[0].map(([, y]) => y);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const box = [left, top, Math.max(...xs) - left, Math.max(...ys) - top];
  // Between its islands, the name would stand in the sea.
  const label = project([p.LABEL_X, p.LABEL_Y]);
  const ashore = label.every((v, i) => v >= box[i] && v <= box[i] + box[i + 2]);
  countries[code] = {
    name: p.NAME_EN,
    at: ashore ? label : [0, 1].map((i) => Math.round(box[i] + box[i + 2] / 2)),
    box,
    d,
  };
}
const sorted = Object.fromEntries(
  Object.entries(countries).sort(([a], [b]) => (a < b ? -1 : 1)),
);
await writeFile(
  new URL("../src/countries.ts", import.meta.url),
  `// Made by scripts/map.mjs from Natural Earth 1:50m (public domain). Do not edit.

export interface Country {
  name: string;
  /** Where its name goes. */
  at: readonly [number, number];
  /** Its largest piece: left, top, width, height. */
  box: readonly [number, number, number, number];
  d: string;
}

/** The world's width in the units of the shapes (Miller projection). */
export const WORLD_WIDTH = ${WIDTH};

/** By ISO 3166-1 alpha-2 code. */
export const COUNTRIES: Readonly<Record<string, Country>> = ${JSON.stringify(sorted)};

/** Land with no code of its own. */
export const OTHER_LAND = ${JSON.stringify(others)};
`,
);
console.log(Object.keys(sorted).length, "countries");
