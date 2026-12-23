import { join } from "node:path";
import type { Exec } from "@media/agents";
import { VOICE_PROJECT } from "./kokoro.js";
import { runTool } from "./tools.js";

/** Importing PyTorch takes a few seconds; the first run may also build the uv environment. */
const GPU_CHECK_TIMEOUT_MS = 2 * 60 * 1000;

export interface GpuReport {
  /** `mps`: PyTorch computed on the Mac's GPU (Metal); `cpu`: it could not. */
  device: "mps" | "cpu";
  torch: string;
}

/**
 * Asks the voice engine's environment whether it can use the GPU (T6,
 * V1-26b): the launchd worker must run Kokoro on Metal, not fall back to CPU.
 */
export async function gpuCheck(
  exec: Exec,
  cwd: string,
  project = VOICE_PROJECT,
): Promise<GpuReport> {
  const { stdout } = await runTool(
    exec,
    "uv",
    [
      "run",
      "--frozen",
      "--no-build",
      "--quiet",
      "--project",
      project,
      "python",
      join(project, "gpu_check.py"),
    ],
    { cwd, timeoutMs: GPU_CHECK_TIMEOUT_MS },
  );
  const last = stdout.trim().split("\n").at(-1) ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    throw new Error(`gpu_check.py printed no JSON: ${last.slice(0, 200)}`);
  }
  const report = parsed as Partial<GpuReport>;
  if (
    (report.device !== "mps" && report.device !== "cpu") ||
    typeof report.torch !== "string"
  )
    throw new Error(
      `gpu_check.py printed an unexpected answer: ${last.slice(0, 200)}`,
    );
  return { device: report.device, torch: report.torch };
}
