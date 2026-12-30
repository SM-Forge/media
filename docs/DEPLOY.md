# Production on one Linux machine

Studio, worker, Postgres 17 and Traefik with plain Docker on one Linux machine
(`deploy/compose.yaml`, project name `media-studio`), from the images CI builds
for `main`. The commands run on your computer; the machine needs only Docker
with Compose and an SSH login that may use it. A merge deploys nothing.

To run everything on your own computer instead, use `compose.yaml` at the root
([README](../README.md)).

No address, host name, account or bucket is in this repository. They are
settings, given at start.

## Settings

From the environment or, where `DEPLOY_SSH` is not set there, from the file
`~/.config/media-studio/deploy.env` (`NAME=value` lines; another path:
`DEPLOY_SETTINGS`). None of them is a secret.

| Name                                        | What it is                                                                                                               |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `DEPLOY_SSH`                                | Command that runs one shell line on the machine, for example `ssh user@vm`                                               |
| `DEPLOY_HOST`                               | Host name of the Studio                                                                                                  |
| `DEPLOY_DNS_PROJECT_ID`                     | Secret manager project that holds the DNS keys (`prod`, `/dns`: `API_KEY`, `SECRET_API_KEY`)                             |
| `DEPLOY_SOUNDS`                             | The sound library's folder **on the machine** (see below). Without it, films get no sound effects                        |
| `DEPLOY_ENVIRONMENT`                        | Optional: the secret manager's environment. Default `prod`                                                               |
| `DEPLOY_TIKTOK_BUFFER`                      | Optional. Default `off`. Set `on` only in production to connect TikTok accounts through Buffer                           |
| `DEPLOY_WORKER_MEMORY`                      | Optional: the worker's limit. Default `4608m`                                                                            |
| `DEPLOY_WORKER_LANES`                       | Optional. Default `off`: one job at a time, so two films take turns. `on` for a larger machine (ADR-M17)                 |
| `DEPLOY_BRANCH`                             | Optional: `develop` for a trial. Default `main`                                                                          |
| `DEPLOY_ACME_CA`                            | Optional: the certificate issuer. For a first try, Let's Encrypt's staging directory                                     |
| `DEPLOY_ACME_EMAIL`, `DEPLOY_DNS_RESOLVERS` | Optional. The resolvers of the DNS check are public ones by default, as the machine's own may answer from a private zone |

`deploy/media.sh` lists a few more, mostly for tests.

Secrets are read from Infisical when a command runs: project `media`,
`/media-studio` and `/media-worker` (names as in
[ENV.template.md](ENV.template.md)). Optional ones are passed on only where
set. On a machine without a person, `INFISICAL_TOKEN` holds the token of a
machine identity; `deploy.env` may fetch it. Nothing else of the shell's
environment reaches the machine.

Compose passes the switch to the Studio as `TIKTOK_BUFFER`. The Studio requires
`DEPLOY_ENVIRONMENT=prod` (the deployment default) and `POSTING_TOKEN_KEY` to
connect accounts. Staging sets `DEPLOY_ENVIRONMENT=staging` and blanks the
account key. Local development has no deployment environment. The switch is
off by default; with it on, the Studio posts and reads the numbers. Never put a Buffer key here or in
the worker. Enter it in [Accounts](CONNECT-PLATFORMS.md#tiktok-through-buffer).

## Deploy

```
deploy/media.sh deploy              # the last commit of main
deploy/media.sh deploy <commit>
```

1. It refuses a commit whose CI run on `main` is not green, and finds both
   images' digests. A service that a commit did not change has the image of the
   last commit that did.
2. It refuses **while a film is made, a post is being sent, is not clear, or is
   due within 30 minutes**, and says which. `--anyway` goes on all the same:
   the worker starts a job that was cut off again.
3. It downloads everything while the version before still runs.
4. It stops the Studio and the worker and makes a backup.
5. It starts Postgres, the migration, the Studio, then the rest, and ends when
   all are healthy.
6. **If the new version does not start, the one before comes back by itself.**
   If the database was changed, it comes back too, from the backup of step 4,
   and posting is stopped.

At the **first start** it stops posting through the Studio's own API and notes
that on the database. Later deployments leave posting as you set it. Do not
start the compose file by hand: a new Studio would post.

Healthy means: Postgres takes connections, the Studio answers `/ready`,
Traefik answers its ping, and the Studio has heard from the worker within the
last 90 seconds.

If the command itself is cut off (no network, a closed computer), run it again.

## Go back

```
deploy/media.sh back
```

Starts the version that ran before; run again, it returns. The database stays
as it is. If the newer version changed it, the command says so and asks: the
older version may not work with it. Then only `restore` is sure.

Before going back past the topic library (V15), read
[TOPICS.md](TOPICS.md#rollback).

## Backup and restore

```
deploy/media.sh backup
deploy/media.sh restore                  # lists the backups on the machine
deploy/media.sh restore <name>           # that database, with the version that made it
deploy/media.sh restore <file>           # a backup on this computer, with the version that runs
```

Each deployment makes a backup; the last 10 stay on the machine. The Studio
also puts one into the bucket each day (`backups/`, 14 days, ADR-M18): that one
is for the day the machine is lost. Download it, deploy, then `restore <file>`.

`restore` makes a backup of now first, and **stops posting**: a backup does not
know what went out after it. Look, then choose Go on. Files in the bucket are
not taken back. What a backup does not hold: the secrets (among them
`POSTING_TOKEN_KEY`, without which every account must be connected again), the
AI logins and the sound library.

## Look

```
deploy/media.sh status
deploy/media.sh logs studio        # traefik, postgres, migrate, worker, claude, watch; -f follows
```

## The alarm from outside

The service `watch` looks every two minutes whether the Studio is ready, a
worker is connected, the certificate has 14 days or more and the disk is less
than 90 % full. Only then it calls `WATCH_URL` (a secret of `/media-studio`),
the address of a watch service that tells you when the calls stop. So a machine
without power is noticed too. `logs watch` says what is wrong. Without
`WATCH_URL`, it only writes that log.

## `claude`

Its licence grants no redistribution, so no image holds it: the worker image
holds only its lock (`apps/worker/cli-claude`). The one-shot service `claude`
installs that into the volume `claude`, which the worker mounts read-only. It
has no secret and no way to the database, and downloads only when the volume
has no folder for this lock, so a restart, a second deployment and `back` to
the version before need no npm. If a new one cannot be downloaded, the
deployment ends before anything changes. After a restart of the machine the
worker finds what is there.

## The sound library

Never in Git or in an image. Copy the library to a folder of the machine (it
needs `sounds.json`), add an empty folder `online/`, make both readable by uid
65532, and set `DEPLOY_SOUNDS` to its absolute path. It is mounted read-only;
sounds found online go to the volume `sounds-online`.

## Test and measure

```
deploy/media.sh smoke                    # programs, models, sounds, both browsers; no AI call
deploy/media.sh measure start
deploy/media.sh measure stop             # prints peak and average
deploy/media.sh measure csv > samples.csv
```

Every 5 seconds: memory and processor of each container, OOM kills, the
machine's memory, processor, steal and traffic. It reads the kernel's files and
costs under 1 % of one processor. A VM usually reports its base clock, not the
real one: for throttling, read
`/sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq` on the host.

## Undo

```
deploy/media.sh down               # containers and networks; keeps every volume
```

To delete the data too, on the machine: `docker volume ls` shows the volumes,
all named `media-studio_…`.

## What is kept, and where secrets are

| Volume          | Holds                                                                 |
| --------------- | --------------------------------------------------------------------- |
| `postgres`      | The database                                                          |
| `certs`         | Certificates, one store for each issuer                               |
| `home`          | The worker's home: the AI logins (`CODEX_HOME` is `~/.codex`)         |
| `work`          | Jobs in work, on disk, not in memory; emptied when the worker starts  |
| `scenes`        | Drawn scenes, kept between finals                                     |
| `claude`        | `claude`, for the last two locks                                      |
| `sounds-online` | Sounds found online (`sounds`: empty, where `DEPLOY_SOUNDS` is unset) |

The user's home on the machine has `media-state/<project>/`: the version that
runs, the one before, and the backups (readable by that user only).

The database password is made anew at each deployment and set in the running
database, so it is stored nowhere else and cannot be lost. The deployment
writes no secret file. Docker itself keeps each container's environment in its
own data folder on the machine, readable by root only: without that, containers
could not start again by themselves after a restart.

## The browser's own sandbox

The browser that photographs web pages builds its sandbox from user namespaces,
which Docker's default seccomp profile refuses. `deploy/seccomp-worker.json` is
that profile and `chroot`, `clone`, `setns`, `unshare`; only the worker has it.
`media.sh` copies it to the machine, named by its content, and `back` uses the
one its version was deployed with. The machine must allow unprivileged user
namespaces (Debian's default). Never `--no-sandbox`.
