import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// What must hold for the deployment (docs/DEPLOY.md). The
// compose file is read as Docker Compose resolves it, with made-up values.
const root = fileURLToPath(new URL("..", import.meta.url));
const folder = `${root}deploy/`;
const digest = `sha256:${"0".repeat(64)}`;

function has(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

interface Service {
  image: string;
  build?: unknown;
  privileged?: boolean;
  read_only: boolean;
  user?: string;
  cap_drop: string[];
  cap_add?: string[];
  security_opt: string[];
  ports?: { published: string }[];
  network_mode?: string;
  networks?: Record<string, unknown>;
  environment?: Record<string, string | null>;
  volumes?: {
    type: string;
    source: string;
    target: string;
    read_only?: boolean;
  }[];
  restart?: string;
  depends_on?: Record<string, { condition: string }>;
  mem_limit?: string;
  memswap_limit?: string;
}

describe.runIf(has("docker", ["compose", "version"]))(
  "deploy/compose.yaml",
  () => {
    const config = (settings: Record<string, string> = {}) =>
      JSON.parse(
        execFileSync(
          "docker",
          [
            ...["compose", "--env-file", "/dev/null"],
            ...["-f", `${folder}compose.yaml`, "config", "--format", "json"],
          ],
          {
            env: {
              PATH: process.env.PATH,
              HOME: process.env.HOME,
              DEPLOY_HOST: "studio.example.org",
              DEPLOY_STUDIO_IMAGE: `example.org/studio@${digest}`,
              DEPLOY_WORKER_IMAGE: `example.org/worker@${digest}`,
              DEPLOY_DB_PASSWORD: "made-up",
              API_KEY: "made-up",
              SECRET_API_KEY: "made-up",
              WORKER_TOKEN: "made-up",
              R2_ENDPOINT: "https://storage.example.org",
              R2_BUCKET: "made-up",
              R2_ACCESS_KEY_ID: "made-up",
              R2_SECRET_ACCESS_KEY: "made-up",
              DEPLOY_SECCOMP: "state/seccomp.json",
              DEPLOY_WATCH_SCRIPT: "made-up",
              ...settings,
            },
          },
        ).toString(),
      ) as {
        name: string;
        services: Record<string, Service>;
        networks: Record<string, { internal?: boolean }>;
      };
    const services = () => Object.entries(config().services);

    test("has its own project name and no storage or sandbox stand-in", () => {
      expect(config().name).toBe("media-studio");
      expect(Object.keys(config().services).sort()).toEqual([
        ...["claude", "migrate", "postgres", "studio", "traefik", "volumes"],
        ...["watch", "worker"],
      ]);
    });

    test("pins every image by digest and builds none", () => {
      for (const [, service] of services()) {
        expect(service.image).toMatch(/@sha256:[a-f0-9]{64}$/);
        expect(service.build).toBeUndefined();
      }
    });

    test("is read-only, without root, privileges or capabilities", () => {
      for (const [name, service] of services()) {
        expect(service.privileged, name).toBeUndefined();
        expect(service.read_only, name).toBe(true);
        expect(service.cap_drop, name).toEqual(["ALL"]);
        // The worker also has its seccomp profile: the browser's sandbox.
        expect(service.security_opt, name).toEqual(
          name === "worker"
            ? ["no-new-privileges:true", "seccomp=state/seccomp.json"]
            : ["no-new-privileges:true"],
        );
        // The one-shot that hands the volumes over: chown, without a network.
        if (name === "volumes") {
          expect(service.cap_add).toEqual(["CHOWN"]);
          expect(service.network_mode).toBe("none");
        } else expect(service.cap_add, name).toBeUndefined();
        // The Studio's image sets its own non-root user, as the worker's does.
        if (name !== "volumes")
          expect(service.user ?? "", name).not.toMatch(/^(0|root)\b/);
        expect(JSON.stringify(service.volumes ?? []), name).not.toContain(
          "docker.sock",
        );
      }
    });

    test("installs claude with a way out, no database and no secret", () => {
      const { services: all } = config();
      const claude = all.claude!;
      expect(claude.image).toBe(all.worker!.image);
      expect(claude.restart).toBe("no");
      expect(claude.user).toBe("65532:65532");
      expect(claude.environment ?? {}).toEqual({});
      expect(Object.keys(claude.networks!)).toEqual(["install"]);
      for (const [name, service] of services())
        if (name !== "claude")
          expect(service.networks?.install, name).toBeUndefined();
      expect(claude.volumes!.map((v) => [v.source, v.target])).toEqual([
        ["claude", "/opt/claude"],
      ]);
      expect(all.worker!.depends_on!.claude!.condition).toBe(
        "service_completed_successfully",
      );
      expect(
        all.worker!.volumes!.find((v) => v.target === "/opt/claude")!.read_only,
      ).toBe(true);
    });

    test("mounts the sound library read-only, from a folder of the VM or empty", () => {
      const sounds = (settings?: Record<string, string>) =>
        config(settings).services.worker!.volumes!.filter((v) =>
          v.target.startsWith("/sounds"),
        );
      expect(sounds()).toMatchObject([
        { type: "volume", source: "sounds", read_only: true },
        { type: "volume", source: "sounds-online", target: "/sounds/online" },
      ]);
      expect(sounds({ DEPLOY_SOUNDS: "/srv/sounds" })[0]).toMatchObject({
        type: "bind",
        source: "/srv/sounds",
        target: "/sounds",
        read_only: true,
      });
    });

    test("does one job at a time unless told otherwise", () => {
      const lanes = (settings?: Record<string, string>) =>
        config(settings).services.worker!.environment!.WORKER_LANES;
      expect(lanes()).toBe("off");
      expect(lanes({ DEPLOY_WORKER_LANES: "on" })).toBe("on");
    });

    test("publishes HTTPS only", () => {
      const published = services().flatMap(([name, s]) =>
        (s.ports ?? []).map((p) => `${name}:${p.published}`),
      );
      expect(published).toEqual(["traefik:443"]);
    });

    test("keeps the database, the DNS keys and the limits where they belong", () => {
      const { services: all, networks } = config();
      const on = (network: string) =>
        Object.keys(all)
          .filter((name) => all[name]!.networks?.[network] !== undefined)
          .sort();
      expect(networks.db!.internal).toBe(true);
      expect(on("db")).toEqual(["migrate", "postgres", "studio"]);
      expect(Object.keys(all.worker!.networks!)).toEqual(["work"]);
      expect(on("front")).toEqual(["studio", "traefik", "watch"]);
      for (const [name, service] of services())
        expect(
          Object.keys(service.environment ?? {}).some((k) =>
            k.startsWith("PORKBUN"),
          ),
          name,
        ).toBe(name === "traefik");
      for (const name of ["studio", "postgres", "worker"])
        expect(all[name]!.memswap_limit, name).toBe(all[name]!.mem_limit);
      expect(Number(all.studio!.mem_limit)).toBe(384 * 1024 ** 2);
      expect(Number(all.postgres!.mem_limit)).toBe(512 * 1024 ** 2);
    });
  },
);

// Docker's default profile and what the browser's own sandbox needs, no more.
test("the seccomp profile refuses by default and adds four calls", () => {
  const profile = JSON.parse(
    readFileSync(`${folder}seccomp-worker.json`, "utf8"),
  ) as {
    defaultAction: string;
    syscalls: { names: string[]; action: string; comment?: string }[];
  };
  expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
  expect(profile.syscalls[0]).toMatchObject({
    names: ["chroot", "clone", "setns", "unshare"],
    action: "SCMP_ACT_ALLOW",
  });
});

describe("the commands of the deployment", () => {
  const scripts = ["media.sh", "measure.sh"].map((name) => `${folder}${name}`);

  test("parse", () => {
    for (const script of scripts) execFileSync("bash", ["-n", script]);
  });

  test.runIf(has("shellcheck", ["--version"]))("pass shellcheck", () => {
    execFileSync("shellcheck", scripts);
  });

  test("write no secret to a file", () => {
    // The rendered compose file holds them: it may only go into a pipe.
    for (const line of readFileSync(scripts[0]!, "utf8").split("\n"))
      if (line.includes("$RENDERED")) expect(line).not.toContain(">");
  });
});

describe("watch.mjs", () => {
  /** Starts a Studio and a watch service, runs one look, says what it wrote and whether it called. */
  async function look(workers: unknown[]) {
    let calls = 0;
    const server = createServer((request, response) => {
      if (request.url === "/secret-address") calls += 1;
      response.end(JSON.stringify({ workers }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const child = spawn(process.execPath, [`${folder}watch.mjs`], {
      env: {
        STUDIO_URL: at,
        WATCH_URL: `${at}/secret-address`,
        HTTPS_AT: "127.0.0.1:1",
        HTTPS_NAME: "studio.example.org",
      },
    });
    const [line] = (await once(child.stdout, "data")) as [Buffer];
    child.kill();
    server.close();
    return { calls, said: line.toString() };
  }

  test("stays silent outside when something is wrong, and says what", async () => {
    const { calls, said } = await look([{ state: "offline" }]);
    expect(calls).toBe(0);
    expect(said).toContain("no worker is connected");
    expect(said).toContain("certificate: ECONNREFUSED");
    expect(said).not.toContain("secret-address");
  });
});
