import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";

const server = createApp();
let base = "";
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("health", async () => {
  const r = await fetch(`${base}/health`);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ status: "ok" });
});
test("root", async () => expect((await fetch(`${base}/`)).status).toBe(200));
test("metrics counts requests", async () => {
  expect(await (await fetch(`${base}/metrics`)).text()).toMatch(
    /^http_requests_total \d+$/m,
  );
});
test("unknown path is 404", async () =>
  expect((await fetch(`${base}/nope`)).status).toBe(404));
