import { lookup } from "node:dns/promises";
import { ConflictError } from "../errors.js";
import { AccountAction, BufferSignIn, SignInRequest } from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { Connections } from "../posting/connections.js";
import { BACK_PATH } from "../posting/sign-ins.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The end of a company's window. The Studio's own page goes on by itself. */
const page = (over: boolean) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Media Studio</title>
<body style="font: 18px/1.5 system-ui, sans-serif; margin: 15vh auto; max-width: 28em; padding: 0 1em">
<h1 style="font-size: 1.4em">${over ? "This sign-in is over" : "Back to the Studio"}</h1>
<p>${over ? "It was used already, or it took too long. Start again in the Studio." : "You can close this window. The Studio shows how it goes on."}</p>
`;

export function registerAccounts(
  app: FastifyInstance,
  service: Connections | undefined,
) {
  const path = "/api/channels/:id/accounts";
  type Route = { Params: { id: string } };
  app.post(
    "/api/accounts/buffer",
    {
      logLevel: "silent",
      // Even malformed JSON and validation errors can quote the request.
      errorHandler(error, _req, reply) {
        if (error instanceof ConflictError)
          return reply.code(409).send({ error: error.message });
        return reply
          .code(400)
          .send({ error: "Could not read the Buffer key. Try again." });
      },
    },
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      const peer = req.socket.remoteAddress?.replace(/^::ffff:/, "");
      // Only the TLS router on the private Compose network may vouch for HTTPS.
      const local = peer === "127.0.0.1" || peer === "::1";
      if (
        !local &&
        !(
          req.headers["x-forwarded-proto"] === "https" &&
          (await lookup("traefik", { all: true }).catch(() => [])).some(
            (a) => a.address === peer,
          )
        )
      )
        throw new ConflictError("Use HTTPS to connect TikTok.");
      const input = BufferSignIn.safeParse(req.body);
      if (!input.success)
        throw new ConflictError("Enter a valid Buffer API key.");
      return need(service, "database").bufferSignIn(input.data);
    },
  );
  app.post("/api/accounts/sign-in", async (req, reply) => {
    reply.header("cache-control", "no-store");
    return need(service, "database").signIn(
      parse(SignInRequest, req.body, "Invalid sign-in."),
    );
  });
  app.get<{ Params: { id: string } }>(
    "/api/accounts/sign-in/:id",
    { preHandler: uuidParam, logLevel: "warn" },
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      return need(service, "database").signInNow(req.params.id);
    },
  );
  // A company sends the owner here with a code in the address. So nothing of
  // this route is logged, and the browser is sent on to an address without it.
  app.get<{ Querystring: Record<string, unknown> }>(
    BACK_PATH,
    { logLevel: "silent" },
    async (req, reply) => {
      const one = (name: string) => {
        const value = req.query[name];
        return typeof value === "string" ? value : undefined;
      };
      reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer");
      const state = one("state");
      if (state === undefined)
        return reply
          .type("text/html; charset=utf-8")
          .send(page(one("over") !== undefined));
      const known = await need(service, "database").cameBack({
        state,
        code: one("code"),
        error: one("error"),
      });
      return reply.redirect(known ? BACK_PATH : `${BACK_PATH}?over=1`, 303);
    },
  );
  app.get<Route>(path, { preHandler: uuidParam }, (req) =>
    need(service, "database").list(req.params.id),
  );
  app.post<Route>(path, { preHandler: uuidParam }, (req) =>
    need(service, "database").change(
      req.params.id,
      parse(AccountAction, req.body, "Invalid account change."),
    ),
  );
}
