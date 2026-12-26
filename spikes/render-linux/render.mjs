// node render.mjs <dir> <out.mp4> [runs]: draws the film of fetch.mjs with the
// worker's own remotionRender, and prints where the time went.
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { availableParallelism } from "node:os";
import { basename, join, resolve } from "node:path";

const [, , dir, out, runs = "1"] = process.argv;
const repo = resolve(process.env.REPO ?? "../..");
const S = await import(`${repo}/packages/schema/dist/index.js`);
const { resolveScene } = await import(`${repo}/packages/scenes/dist/index.js`);
const { remotionRender } = await import(`${repo}/apps/worker/dist/index.js`);

const server = createServer(async (req, res) => {
  const file = join(dir, basename(req.url));
  const { size } = await stat(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
  const first = range ? Number(range[1]) : 0;
  const last = range?.[2] ? Number(range[2]) : size - 1;
  res.writeHead(range ? 206 : 200, {
    "content-type": await readFile(`${file}.type`, "utf8"),
    "content-length": last - first + 1,
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    ...(range && { "content-range": `bytes ${first}-${last}/${size}` }),
  });
  createReadStream(file, { start: first, end: last }).pipe(res);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const { port } = server.address();

const i = JSON.parse(await readFile(join(dir, "input.json"), "utf8"));
const { storyboard, issues } = S.composeStoryboard(
  i.plan,
  i.script,
  i.voice,
  resolveScene,
);
if (issues.length > 0) throw new Error(JSON.stringify(issues));
const shown = S.visualsShown(storyboard.scenes);
const inputProps = {
  storyboard,
  brandKit: i.brandKit,
  avatar: i.avatar,
  presenter: i.presenter,
  zone: i.zone,
  audioSrc: null,
  visuals: i.visuals
    .filter((v) => shown.includes(v.assetId))
    .map((v) => ({ ...v, url: `http://127.0.0.1:${port}/${v.assetId}` })),
};
for (let run = 1; run <= Number(runs); run += 1) {
  const start = Date.now();
  let times;
  await remotionRender({
    inputProps,
    output: resolve(out),
    onTimes: (t) => (times = t),
  });
  console.log(
    JSON.stringify({
      run,
      platform: process.platform,
      cores: availableParallelism(),
      seconds: (Date.now() - start) / 1000,
      ...times,
    }),
  );
}
server.close();
