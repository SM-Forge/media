// Aggregates ../out/t5/<agent>/run-*.json into the numbers of docs/phase0/T5.md.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
const avg = (xs) => (xs.length ? sum(xs) / xs.length : 0);
for (const agent of ["claude", "codex"]) {
  const dir = path.resolve("../out/t5", agent);
  const runs = readdirSync(dir)
    .filter((f) => /^run-\d+\.json$/.test(f))
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")));
  const calls = runs.flatMap((r) => [
    ...(r.script?.tries ?? []),
    ...(r.storyboard?.tries ?? []),
  ]);
  const perRun = runs.map((r) => {
    const t = [...(r.script?.tries ?? []), ...(r.storyboard?.tries ?? [])];
    return {
      calls: t.length,
      ms: sum(t.map((x) => x.ms)),
      input: sum(
        t.map(
          (x) =>
            (x.usage?.input ?? 0) +
            (x.usage?.cacheRead ?? 0) +
            (x.usage?.cacheWrite ?? 0),
        ),
      ),
      output: sum(t.map((x) => x.usage?.output)),
      usd: sum(t.map((x) => x.usage?.apiEquivalentUsd)),
    };
  });
  const sbFirst = runs.filter(
    (r) => r.storyboard?.tries.length === 1 && r.storyboard.ok,
  ).length;
  const scFirst = runs.filter(
    (r) => r.script?.tries.length === 1 && r.script.ok,
  ).length;
  const firstErrors = runs.flatMap((r) =>
    [...(r.script?.tries ?? []), ...(r.storyboard?.tries ?? [])]
      .filter((t) => !t.valid)
      .map((t) => t.errors?.split("\n")[0]),
  );
  console.log(
    JSON.stringify(
      {
        agent,
        runs: runs.length,
        valid: runs.filter((r) => r.valid).length,
        validFirstTry: runs.filter((r) => r.firstTry).length,
        scriptFirstTry: scFirst,
        storyboardFirstTry: sbFirst,
        usageLimitHits: calls.filter((c) => c.usageLimit).length,
        callsPerRun: avg(perRun.map((r) => r.calls)),
        secPerRun: +(avg(perRun.map((r) => r.ms)) / 1000).toFixed(1),
        secPerCall: +(avg(calls.map((c) => c.ms)) / 1000).toFixed(1),
        inputTokensPerRun: Math.round(avg(perRun.map((r) => r.input))),
        outputTokensPerRun: Math.round(avg(perRun.map((r) => r.output))),
        apiEquivalentUsdPerRun: +avg(perRun.map((r) => r.usd)).toFixed(3),
        models: [...new Set(calls.flatMap((c) => c.usage?.models ?? []))],
        scenesPerStoryboard: +avg(
          runs
            .filter((r) => r.storyboard?.ok)
            .map((r) => r.storyboard.data.scenes.length),
        ).toFixed(1),
        narrationSec: +(avg(runs.map((r) => r.durationMs ?? 0)) / 1000).toFixed(
          1,
        ),
        rejectedTries: firstErrors,
      },
      null,
      1,
    ),
  );
}
