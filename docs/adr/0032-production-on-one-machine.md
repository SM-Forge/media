# ADR-M32 — Production is one Linux machine, with a deployment of this repo's own

- **Status:** Accepted (owner, 2026-12-29)
- **Requirements:** TRD §10; replaces its K3s and ArgoCD parts, and the "proof only" of [ADR-M31](0031-proof-on-linux.md) for the server

## Context

The proof on Linux worked. Production has one owner, one Studio and one worker.
The platform's K3s and ArgoCD would bring a second repo, staging and rollouts
that this does not need. The platform's own workflows must stay as they are.

## Decision

- **Docker Compose on one Linux machine,** `deploy/`, driven from the owner's
  computer over SSH by `deploy/media.sh` ([DEPLOY.md](../DEPLOY.md)). Nothing
  in it names a machine: a rented one takes other settings, no other code.
- **No staging.** Development is `localhost` (`compose.yaml` at the root).
- **CI only builds and publishes** the images of `main`. A merge deploys nothing.
- **A deployment never cuts off** a film or a post, unless told to. It makes a
  backup with the Studio stopped, so nothing is missing in it.
- **A version that does not start is taken back by itself.** The database comes
  back with it only if its migrations were applied. Then posting stays stopped,
  as after every restore (ADR-M18).
- **`back` leaves the database as it is.** A version that lacks a migration of
  the running one may start and still be wrong: the command says so, and names
  the backup that is sure.
- **One job at a time** (`WORKER_LANES=off`, ADR-M17).
- **The alarm is silence:** `watch` calls an outside service while all is well.

## Alternatives

- **K3s and ArgoCD.** More memory and more parts for one replica of each.
- **A pull by the machine itself at each merge.** It would restart in the middle
  of a film, and the machine would need access to the secret manager.
- **Migrations that can be undone.** Twice the migrations, and the undo is what
  nobody tests. A backup from a moment before is simpler.

## Consequences

- A deployment takes the Studio away for a minute or two.
- The secrets are in the containers' settings on the machine, readable by root.
- The TRD's K3s parts (§10.2, §10.3) go when the Mac's code goes.
