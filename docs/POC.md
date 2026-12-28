# The proof of production on one Linux VM

Studio, worker, Postgres 17 and Traefik with plain Docker on one Linux VM
(`deploy/poc/compose.yaml`, project name `media-poc`), from the images CI
builds for `develop`. The commands run on the owner's computer; the VM needs
only Docker with Compose and an SSH login that may use it.

No address, host name, account or bucket is in this repository. They are
settings, given at start.

## Settings

| Name                                                                                                      | What it is                                                                                                          |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `POC_SSH`                                                                                                 | Command that runs one shell line on the VM, for example `ssh user@vm`                                               |
| `POC_HOST`                                                                                                | Host name of the Studio                                                                                             |
| `POC_DNS_PROJECT_ID`                                                                                      | Secret manager project that holds the DNS keys (`prod`, `/dns`: `API_KEY`, `SECRET_API_KEY`)                        |
| `POC_ACME_CA`                                                                                             | Optional: the certificate issuer. For a first try, Let's Encrypt's staging directory                                |
| `POC_ACME_EMAIL`, `POC_DNS_RESOLVERS`                                                                     | Optional. The resolvers of the DNS check are public ones by default, as the VM's own may answer from a private zone |
| `POC_PROJECT`, `POC_HTTPS_PORT`, `POC_REGISTRY`, `POC_PLATFORM`, `POC_WORKER_MEMORY`, `POC_COMPOSE_EXTRA` | Optional, mostly for tests                                                                                          |

`POC_SOUNDS` is the folder of the sound library **on the VM** (see below).

Secrets are read from Infisical when a command runs: project `media`,
environment `staging`, `/media-studio` and `/media-worker` (names as in
[ENV.template.md](ENV.template.md)). Optional ones are passed on only where
set, among them `CLAUDE_CODE_OAUTH_TOKEN`, `YOUTUBE_API_KEY`,
`MODAL_VOICE_URL` and `MODAL_VOICE_KEY`. Nothing else of the shell's
environment reaches the VM.

## Deploy

```
deploy/poc/poc.sh deploy <commit of develop>
```

It refuses a commit whose `develop` CI run is not green, finds both images'
digests, copies the seccomp profile to the VM, installs `claude` into its
volume, starts Postgres, runs the migration, starts the Studio, then the worker
and Traefik, and ends when all are healthy.

At the **first start** it stops posting through the Studio's own API and notes
that on the database. Later deployments leave posting as you set it. A new
Studio has no channel, so the Autopilot is off. Do not start the compose file
by hand: a new Studio would post.

Healthy means: Postgres takes connections, the Studio answers `/ready`,
Traefik answers its ping (that does not prove the certificate: open the page),
and the Studio has heard from the worker within the last 90 seconds.

## `claude`

Its licence grants no redistribution, so no image holds it: the worker image
holds only its lock (`apps/worker/cli-claude`). The one-shot service `claude`
installs that into the volume `claude`, which the worker mounts read-only. It
has no secret and no way to the database, and downloads only when the volume
has no folder for this lock, so a restart, a second deployment and `back` to
the version before need no npm. If a new one cannot be downloaded, the
deployment ends before anything changes. After a restart of the VM the worker
finds what is there.

## The sound library

Never in Git or in an image. Copy the library to a folder of the VM (it needs
`sounds.json`), add an empty folder `online/`, make both readable by uid 65532,
and set `POC_SOUNDS` to its absolute path at **every** command that deploys.
It is mounted read-only; sounds found online go to the volume `sounds-online`.
Without `POC_SOUNDS` everything starts, the worker says `sound library
missing`, and films get no sound effects.

## Test the worker image

```
deploy/poc/poc.sh smoke
```

Runs `node smoke/smoke.mjs --require-claude` in the running worker: programs,
models, the sound library, both browsers. No AI call.

## Look

```
deploy/poc/poc.sh status
deploy/poc/poc.sh logs studio        # traefik, postgres, migrate, worker, claude; -f follows
```

## Go back

```
deploy/poc/poc.sh back
```

Starts the version that ran before; run again, it returns. The database is
never taken back: where a migration lies between the two, it says which and
asks (`--yes` answers for a script).

## Measure

```
deploy/poc/poc.sh measure start
deploy/poc/poc.sh measure stop       # prints peak and average
deploy/poc/poc.sh measure csv > samples.csv
```

Every 5 seconds: memory and processor of each container, OOM kills, the VM's
memory, processor, steal and traffic. It reads the kernel's files and costs
under 1 % of one processor. A VM usually reports its base clock, not the real
one: for throttling, read
`/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq` on the host.

## Undo

```
deploy/poc/poc.sh down               # containers and networks; keeps every volume
```

To delete the data too, on the VM:
`docker volume rm media-poc_postgres media-poc_certs media-poc_home media-poc_work media-poc_scenes media-poc_claude media-poc_sounds media-poc_sounds-online`.

## What is kept, and where secrets are

| Volume          | Holds                                                                |
| --------------- | -------------------------------------------------------------------- |
| `postgres`      | The database                                                         |
| `certs`         | Certificates, one store for each issuer                              |
| `home`          | The worker's home: the AI logins (`CODEX_HOME` is `~/.codex`)        |
| `work`          | Jobs in work, on disk, not in memory; emptied when the worker starts |
| `scenes`        | Drawn scenes, kept between finals                                    |
| `claude`        | `claude`, for the last two locks                                     |
| `sounds-online` | Sounds found online (`sounds`: empty, where `POC_SOUNDS` is unset)   |

The database password is made anew at each deployment and set in the running
database, so it is stored nowhere else and cannot be lost. The deployment
writes no secret file. Docker itself keeps each container's environment in its
own data folder on the VM, readable by root only: without that, containers
could not start again by themselves after a restart.

## The browser's own sandbox

The browser that photographs web pages builds its sandbox from user namespaces,
which Docker's default seccomp profile refuses. `deploy/poc/seccomp-worker.json`
is that profile and `chroot`, `clone`, `setns`, `unshare`; only the worker has
it. `poc.sh` copies it to `media-poc-state/<project>/` on the VM, named by its
content, and `back` uses the one its version was deployed with. The VM must
allow unprivileged user namespaces (Debian's default). Never `--no-sandbox`.

The home volume covers `/home/worker`; `CODEX_HOME` in it is made at the
worker's start.
