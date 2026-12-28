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
digests, starts Postgres, runs the migration, starts the Studio, then the
worker and Traefik, and ends when all are healthy.

At the **first start** it stops posting through the Studio's own API and notes
that on the database. Later deployments leave posting as you set it. A new
Studio has no channel, so the Autopilot is off. Do not start the compose file
by hand: a new Studio would post.

Healthy means: Postgres takes connections, the Studio answers `/ready`,
Traefik answers its ping (that does not prove the certificate: open the page),
and the Studio has heard from the worker within the last 90 seconds.

## Look

```
deploy/poc/poc.sh status
deploy/poc/poc.sh logs studio        # traefik, postgres, migrate, worker; -f follows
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
`docker volume rm media-poc_postgres media-poc_certs media-poc_home media-poc_work media-poc_scenes`.

## What is kept, and where secrets are

| Volume     | Holds                                                                |
| ---------- | -------------------------------------------------------------------- |
| `postgres` | The database                                                         |
| `certs`    | Certificates, one store for each issuer                              |
| `home`     | The worker's home: the AI logins (`CODEX_HOME` is `~/.codex`)        |
| `work`     | Jobs in work, on disk, not in memory; emptied when the worker starts |
| `scenes`   | Drawn scenes, kept between finals                                    |

The database password is made anew at each deployment and set in the running
database, so it is stored nowhere else and cannot be lost. The deployment
writes no secret file. Docker itself keeps each container's environment in its
own data folder on the VM, readable by root only: without that, containers
could not start again by themselves after a restart.

## For the worker image

The home volume covers `/home/worker`: what the image must bring up to date at
each release (such as the sound library) belongs outside it, named by an `ENV`
in the image (`SOUND_LIBRARY`). If the browser needs a seccomp profile for its
own protection, it goes into the compose file; never `--no-sandbox`.
