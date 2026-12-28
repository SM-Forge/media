# ADR-M31 — A proof on Linux, with the library voice on a rented graphics chip

- **Status:** Accepted for the proof only (POC-1, #420)
- **Requirements:** PRD C-BUD, C-AI, FR-VO-10; TRD TC-5, TC-9, TC-8

## Context

We need to find out whether a rented Linux server can run the Studio and worker,
and which size to rent. The directed library voice and the cloned voice need a
GPU for this workload. A small Linux server has no GPU.

## Decision

Run the Studio and worker in Linux containers for the proof. Allow Modal as the
sole exception to the no-paid-services rule in AGENTS.md (TC-5) and to
[ADR-M7](0007-voice-stack.md)'s Mac-only rule for special voices. The exception
covers the directed library voice Aiden only, within the free monthly credit
and with a hard spending limit. If the limit is reached or Aiden is unavailable,
the voice job fails visibly. It never substitutes another voice silently.

Only the script's lines and their stage directions are sent to Modal. No
audio is uploaded. The cloned voice and its samples stay on the Mac in every
form, including derived audio and voice embeddings. No other paid service is
allowed. LLM work still uses the `claude` and `codex` CLIs through
`AgentRunner`. With the proof settings unset, behaviour stays as it is today.

Proof PRs target `develop`. Merge `main` into `develop` before starting work
and before deploying. During the proof, the merge goes in that direction only.
Add no database migrations on `develop`. CI builds both Linux amd64 images and
gives each a `develop-<7-character SHA>` tag only after verification and both
builds succeed. Deploy the checked images by digest.

At the end, `develop` reaches `main` only with the owner's explicit approval.
Otherwise, delete `develop`.

## Consequences

- The proof can measure Linux resource use and Aiden's remote synthesis time
  and credit use. It leaves clone performance on Linux unmeasured.
- Production needs its own decision about server sizing and voice execution.

## Alternatives

- Run Aiden on the Mac during the proof. This leaves an ongoing dependency on
  the Mac and skips testing remote synthesis.
- Use a CPU library voice. That leaves Aiden's quality and latency untested.
- Rent a GPU-equipped server. A separate GPU service lets the proof measure
  the always-on CPU server and the voice workload separately.
