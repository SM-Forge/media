// node fetch.mjs <video.json> <dir>: the last final's input of a video (the
// JSON of GET /api/videos/:id) and the files its scenes show, so that both
// runtimes draw the same film from the same local files. Reads only.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [, , from, dir] = process.argv;
const studio = process.env.STUDIO_URL ?? "http://127.0.0.1:8080";
const { steps } = JSON.parse(await readFile(from, "utf8"));
const { input } = steps.filter((s) => s.kind === "final").at(-1);
await mkdir(dir, { recursive: true });
await writeFile(join(dir, "input.json"), JSON.stringify(input));
for (const { assetId } of input.visuals) {
  const { url } = await (
    await fetch(`${studio}/api/assets/${assetId}/url`)
  ).json();
  const file = await fetch(url);
  if (!file.ok) throw new Error(`${assetId}: ${file.status}`);
  await writeFile(join(dir, assetId), Buffer.from(await file.arrayBuffer()));
  await writeFile(
    join(dir, `${assetId}.type`),
    file.headers.get("content-type") ?? "application/octet-stream",
  );
}
