import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

// POC-4: what must hold for the deployment of the proof (docs/POC.md). The
// compose file is read as Docker Compose resolves it, with made-up values.
const root = fileURLToPath(new URL("..", import.meta.url));
const folder = `${root}deploy/poc/`;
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
  volumes?: { type: string; source: string }[];
  mem_limit?: string;
  memswap_limit?: string;
}

describe.runIf(has("docker", ["compose", "version"]))(
  "deploy/poc/compose.yaml",
  () => {
    const config = () =>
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
              POC_HOST: "studio.example.org",
              POC_STUDIO_IMAGE: `example.org/studio@${digest}`,
              POC_WORKER_IMAGE: `example.org/worker@${digest}`,
              POC_DB_PASSWORD: "made-up",
              API_KEY: "made-up",
              SECRET_API_KEY: "made-up",
              WORKER_TOKEN: "made-up",
              R2_ENDPOINT: "https://storage.example.org",
              R2_BUCKET: "made-up",
              R2_ACCESS_KEY_ID: "made-up",
              R2_SECRET_ACCESS_KEY: "made-up",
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
      expect(config().name).toBe("media-poc");
      expect(Object.keys(config().services).sort()).toEqual([
        ...["migrate", "postgres", "studio", "traefik", "volumes", "worker"],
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
        expect(service.security_opt, name).toEqual(["no-new-privileges:true"]);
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
      expect(on("front")).toEqual(["studio", "traefik"]);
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

describe("the commands of the deployment", () => {
  const scripts = ["poc.sh", "measure.sh"].map((name) => `${folder}${name}`);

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
