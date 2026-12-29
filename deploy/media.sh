#!/usr/bin/env bash
# Deploys and looks after one Studio with its worker on one Linux machine
# (docs/DEPLOY.md). Runs on your computer; everything on the machine goes
# through $DEPLOY_SSH.
#
#   media.sh deploy [<version>] [--anyway] [--yes]   a commit; default: the branch's last
#   media.sh back [--anyway] [--yes]
#   media.sh backup
#   media.sh restore [<name> | <file on this computer>] [--anyway] [--yes]
#   media.sh status
#   media.sh logs <service> [-f]
#   media.sh smoke                                   the worker image's own test
#   media.sh measure start|stop|summary|csv
#   media.sh down                                    keeps the volumes
#
# --anyway: also while a film is made or a post is near. --yes: asks nothing.
#
# Settings, from the environment or, where DEPLOY_SSH is not set there, from the
# file $DEPLOY_SETTINGS (default ~/.config/media-studio/deploy.env; no secret):
#   DEPLOY_SSH   command that runs one shell line on the machine, e.g. "ssh ops@vm"
#   DEPLOY_HOST  host name of the Studio
#   DEPLOY_DNS_PROJECT_ID  secret manager project of the DNS keys (path /dns, prod)
#   optional: DEPLOY_ENVIRONMENT (of the secret manager; default prod),
#   DEPLOY_BRANCH (main, or develop for a trial), DEPLOY_PROJECT,
#   DEPLOY_SOUNDS (the sound library's folder on the machine; without it, no effects),
#   DEPLOY_WORKER_MEMORY, DEPLOY_WORKER_LANES, DEPLOY_HTTPS_PORT, DEPLOY_ACME_CA,
#   DEPLOY_ACME_EMAIL, DEPLOY_DNS_RESOLVERS, DEPLOY_REGISTRY, DEPLOY_REPOSITORY,
#   DEPLOY_PLATFORM, DEPLOY_COMPOSE_EXTRA (one more compose file),
#   DEPLOY_SECRETS=environment (tests: take the values from the environment)
set -euo pipefail

SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
DIR=$(dirname "$SELF")
ROOT=$(cd "$DIR/.." && pwd)

die() { echo "media: $*" >&2; exit 1; }

SETTINGS=${DEPLOY_SETTINGS:-$HOME/.config/media-studio/deploy.env}
if [ -z "${DEPLOY_SSH:-}" ] && [ -f "$SETTINGS" ]; then
  set -a
  # shellcheck source=/dev/null
  . "$SETTINGS"
  set +a
fi
PROJECT=${DEPLOY_PROJECT:-media-studio}
REGISTRY=${DEPLOY_REGISTRY:-ghcr.io/sm-forge}
REPOSITORY=${DEPLOY_REPOSITORY:-SM-Forge/media}
BRANCH=${DEPLOY_BRANCH:-main}
DATABASE=media_media_studio
FIRST_START="media: posting was stopped at the first start"
KEEP_BACKUPS=10

[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "DEPLOY_PROJECT: lower case letters, digits, - and _"
[ -n "${DEPLOY_SSH:-}" ] || die "DEPLOY_SSH is not set"
case "$BRANCH" in
  main) TAG=sha- ;;
  develop) TAG=develop- ;;
  *) die "DEPLOY_BRANCH: main or develop" ;;
esac
read -ra SSH <<<"$DEPLOY_SSH"
# Paths under the home of the machine's user.
STATE="media-state/$PROJECT"
BACKUPS="$STATE/backups"

vm() { "${SSH[@]}" "$1"; }
compose_vm() { vm "docker compose --progress quiet -p $PROJECT $*"; }
# The rendered file holds the secrets: only ever through a pipe.
compose_file() { printf '%s\n' "$RENDERED" | compose_vm -f - "$*"; }
# SQL from the input. sql [<database>]
sql() { compose_vm "exec -T postgres psql -U media -d ${1:-$DATABASE} -v ON_ERROR_STOP=1 -tAq"; }
read_state() { vm "cat $STATE/$1 2>/dev/null || true" </dev/null; }
short() { echo "${1:0:7}"; }

# containers stop|start <service>...: works without the compose file.
containers() {
  local what=$1 name filter="--filter label=com.docker.compose.project=$PROJECT"
  shift
  for name in "$@"; do
    vm "docker ps -aq $filter --filter label=com.docker.compose.service=$name | xargs -r docker $what" >/dev/null </dev/null
  done
}

confirm() { # <word>
  local answer=
  [ -z "${DEPLOY_YES:-}" ] || return 0
  read -rp "Type $1 to go on: " answer || true
  [ "$answer" = "$1" ] || die "nothing changed"
}

# Runs this script again with the secrets in its environment and nothing else
# of this computer's, so that no token of your shell reaches the machine.
with_secrets() {
  if [ "${DEPLOY_SECRETS:-infisical}" = environment ]; then
    exec bash "$SELF" "$@"
  fi
  [ -n "${DEPLOY_DNS_PROJECT_ID:-}" ] || die "DEPLOY_DNS_PROJECT_ID is not set"
  local keep=() name environment=${DEPLOY_ENVIRONMENT:-prod} project
  # Named, because a machine identity gets no project from .infisical.yaml by itself.
  project=$(sed -n 's/^ *project-id: *"\{0,1\}\([0-9a-f-]\{36\}\).*/\1/p' "$ROOT/.infisical.yaml")
  [ -n "$project" ] || die "no project-id in .infisical.yaml"
  for name in PATH HOME USER LANG TMPDIR SSH_AUTH_SOCK INFISICAL_TOKEN INFISICAL_API_URL DOCKER_CONFIG ${!DEPLOY_@}; do
    [ -n "${!name:-}" ] && keep+=("$name=${!name}")
  done
  cd "$ROOT"
  exec env -i "${keep[@]}" \
    infisical run --silent --projectId="$project" --env="$environment" --path=/media-studio -- \
    infisical run --silent --projectId="$project" --env="$environment" --path=/media-worker -- \
    infisical run --silent --projectId="$DEPLOY_DNS_PROJECT_ID" --env=prod --path=/dns -- \
    bash "$SELF" "$@"
}

# --- What must not be cut off -------------------------------------------------

# One line for each reason to wait. A post that waits during a Stop is none.
busy() {
  sql <<'SQL'
select 'a film is being made' from step where status = 'running' having count(*) > 0
union all
select 'topics are being looked for' from trend_scan where status in ('queued', 'running') having count(*) > 0
union all
select 'a style is being written' from style_run where status in ('queued', 'running') having count(*) > 0
union all
select 'a voice is being tried' from voice_take where status in ('queued', 'running') having count(*) > 0
union all
select 'a post is being sent' from post
  where (posted_at is null and (state = 'sending' or doing in ('publish', 'schedule', 'take_back')))
    or busy_until > now() or upload_until > now() having count(*) > 0
union all
select 'a post is not clear: decide in the Studio' from post
  where posted_at is null and state = 'ask' having count(*) > 0
union all
select 'a post is due within 30 minutes' from post
  where posted_at is null and state = 'planned'
    and planned_at between now() - interval '1 hour' and now() + interval '30 minutes'
    and not exists (select 1 from settings where posting_stopped) having count(*) > 0;
SQL
}

refuse_if_busy() {
  local reasons
  reasons=$(busy) || reasons="the database does not say what is going on"
  [ -n "$reasons" ] || return 0
  echo "Not now:" >&2
  echo "  ${reasons//$'\n'/$'\n'  }" >&2
  [ -n "${DEPLOY_ANYWAY:-}" ] || die "nothing changed; try later, or with --anyway"
  echo "Going on anyway." >&2
}

database_runs() { [ -n "$(compose_vm "ps -q --status running postgres" </dev/null 2>/dev/null)" ]; }

# --- One version --------------------------------------------------------------
# A version is one line: commit studio-image worker-image migrations profile

# The profile has to be a file on the machine before `up`: Compose reads it there.
# Named by its content, so `back` finds the one its version was deployed with.
profile_hash() { openssl dgst -sha256 -r "$DIR/seccomp-worker.json" | cut -c1-16; }
put_profile() { # <hash of the version>
  local hash=$1
  if ! vm "test -f $STATE/seccomp-$hash.json" </dev/null; then
    hash=$(profile_hash)
    vm "mkdir -p $STATE && cat > $STATE/seccomp-$hash.json" <"$DIR/seccomp-worker.json"
  fi
  # From the home of the machine's user, where the commands run.
  export DEPLOY_SECCOMP="$STATE/seccomp-$hash.json"
}

# Sets RENDERED, the compose file with every value, for this version.
render() { # <version>
  local _sha studio worker _migrations profile
  read -r _sha studio worker _migrations profile <<<"$1"
  export DEPLOY_STUDIO_IMAGE=$studio DEPLOY_WORKER_IMAGE=$worker
  put_profile "$profile"
  DEPLOY_WATCH_SCRIPT=$(cat "$DIR/watch.mjs")
  # Made anew each time and set in the database below: nothing to keep,
  # nothing to lose, nothing in Git.
  DEPLOY_DB_PASSWORD=$(openssl rand -hex 32)
  export DEPLOY_WATCH_SCRIPT DEPLOY_DB_PASSWORD
  local files=(-f "$DIR/compose.yaml")
  [ -n "${DEPLOY_COMPOSE_EXTRA:-}" ] && files+=(-f "$DEPLOY_COMPOSE_EXTRA")
  RENDERED=$(docker compose --env-file /dev/null -p "$PROJECT" "${files[@]}" config)
}

# Everything that can be done while the version before still runs.
prepare() {
  if [ -n "${DEPLOY_SOUNDS:-}" ]; then
    [[ "$DEPLOY_SOUNDS" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "DEPLOY_SOUNDS: an absolute path of the machine"
    vm "test -f $DEPLOY_SOUNDS/sounds.json && test -d $DEPLOY_SOUNDS/online" </dev/null ||
      die "DEPLOY_SOUNDS: the folder needs sounds.json and an empty folder online/"
  fi
  render "$1"
  echo "Images ..."
  compose_file "pull -q" || die "the images could not be downloaded; nothing was changed"
  echo "claude ..."
  compose_file "run --rm -T --no-deps claude" ||
    die "claude could not be installed; nothing was changed"
}

start_database() {
  compose_file "up -d --wait --wait-timeout 180 postgres"
  printf "alter user media password '%s';\n" "$DEPLOY_DB_PASSWORD" | sql postgres
}

# With the Studio's own command: it takes an empty database only, all or
# nothing, and stops posting, as a backup does not know what went out after it.
fill_database() { # <backup>
  echo "Database from the backup $1 ..."
  printf '%s\n' "drop database if exists media_restore with (force);" "create database media_restore;" | sql postgres
  # The password is the first line of the input, the backup the rest.
  local script='const fs=require("node:fs"),all=fs.readFileSync(0),end=all.indexOf(10);
    process.env.PGPASSWORD=all.subarray(0,end).toString();
    fs.writeFileSync("/tmp/restore.dump",all.subarray(end+1));
    process.argv=[process.argv[0],"main.js","restore-database","/tmp/restore.dump"];
    import("/app/apps/studio/dist/main.js")'
  printf '%s\n' "$DEPLOY_DB_PASSWORD" |
    vm "cat - $BACKUPS/$1.dump | docker run --rm -i --network ${PROJECT}_db --read-only --cap-drop ALL \
      --security-opt no-new-privileges:true --memory 2g --tmpfs /tmp:size=1536m,mode=1777 \
      -e PGHOST=postgres -e PGUSER=media -e PGDATABASE=media_restore $DEPLOY_STUDIO_IMAGE -e '$script'"
  printf '%s\n' "drop database $DATABASE with (force);" "alter database media_restore rename to $DATABASE;" | sql postgres
}

posting_stopped_once() {
  local mark
  mark=$(sql <<<"select shobj_description(oid, 'pg_database') from pg_database where datname = current_database();")
  if [ "$mark" = "$FIRST_START" ]; then return 0; fi
  # A new database posts by default. Stop it through the Studio's own API,
  # once: a later "Go on" of the owner stays.
  printf '%s\n' \
    "fetch('http://127.0.0.1:8080/api/posting',{method:'PUT',headers:{'content-type':'application/json'},body:'{\"stopped\":true}'})" \
    ".then(async r=>{const b=await r.json();if(!r.ok||b.stopped!==true)throw new Error('status '+r.status)})" \
    ".catch(e=>{console.error(e.message);process.exit(1)})" |
    compose_vm "exec -T studio /nodejs/bin/node -" || die "posting could not be stopped; the worker was not started"
  sql <<<"comment on database $DATABASE is '$FIRST_START';"
  echo "Posting is stopped. It stays so until you choose Go on."
}

# Runs as a command of its own (_start), so that any failure in it ends it and
# `change` can go back.
start() { # <version> [<backup to start from>]
  render "$1"
  echo "Database ..."
  start_database
  [ -z "${2:-}" ] || fill_database "$2"
  echo "Migration and Studio ..."
  compose_file "up -d --wait --wait-timeout 300 studio"
  posting_stopped_once
  echo "Worker, Traefik and watch ..."
  compose_file "up -d --wait --wait-timeout 600 --remove-orphans"
}

# --- Backups ------------------------------------------------------------------

# On the machine, for its last changes. The Studio's own daily one goes to the bucket.
BACKUP=
make_backup() { # <version that runs>
  local name
  name=$(date -u +%Y%m%dT%H%M%SZ)-$(short "$1")
  echo "Backup $name ..."
  printf '%s\n' "$1" | vm "set -e; umask 077; mkdir -p $BACKUPS; cat > $BACKUPS/$name.version
    docker compose -p $PROJECT exec -T postgres pg_dump -U media -Fc $DATABASE </dev/null > $BACKUPS/$name.part
    docker compose -p $PROJECT exec -T postgres pg_restore --list < $BACKUPS/$name.part > /dev/null
    mv $BACKUPS/$name.part $BACKUPS/$name.dump" || return 1
  BACKUP=$name
}

list_backups() { vm "cd $BACKUPS 2>/dev/null && ls -1 | sed -n 's/\.dump\$//p' || true" </dev/null; }

# --- From one version to another ----------------------------------------------

migrations() { awk '{print $4}' <<<"$1" | tr , '\n' | sort; }
applied() { sql <<<"select count(*) from drizzle.__drizzle_migrations;"; }

# The running version becomes the previous one.
save() { # <version>
  local current
  current=$(read_state current)
  if [ -n "$current" ] && [ "${current%% *}" != "${1%% *}" ]; then
    printf '%s\n' "$current" | vm "cat > $STATE/previous"
  fi
  printf '%s\n' "$1" | vm "mkdir -p $STATE && cat > $STATE/current"
}

# What no version of the two needs any more. Never a reason to fail.
clean() {
  local keep old
  keep=$(read_state current; read_state previous)
  vm "docker images --digests --format '{{.Repository}}@{{.Digest}} {{.ID}}'" </dev/null |
    while read -r image id; do
      [[ "$image" == "$REGISTRY"/media-studio@* || "$image" == "$REGISTRY"/media-worker@* ]] || continue
      [[ "$keep" == *"$image"* ]] || echo "$id"
    done | sort -u | vm "xargs -r docker rmi -f >/dev/null 2>&1 || true"
  old=$(list_backups | sort -r | tail -n +$((KEEP_BACKUPS + 1)))
  [ -z "$old" ] || printf '%s\n' "$old" | vm "cd $BACKUPS && while read -r name; do rm -f \$name.dump \$name.version; done"
}

change() { # <version> [<backup to start from>]
  local new=$1 from=${2:-} old before=0 after=0 restore=
  old=$(read_state current)
  prepare "$new"
  if [ -n "$old" ]; then
    # After `down` or a crash: the backup needs it.
    database_runs || start_database
    refuse_if_busy
    # Nothing is written from here on, so the backup holds everything.
    containers "stop -t 30" watch worker studio
    if ! make_backup "$old"; then
      containers start studio worker watch
      die "no backup, so nothing was changed; $(short "$old") was started again"
    fi
    before=$(applied) || before=unreadable
  fi
  if bash "$SELF" _start "$new" "$from"; then
    save "$new"
    clean
    show
    return 0
  fi

  echo "$(short "$new") did not start. Its last words:" >&2
  compose_vm "logs --no-color --tail 15 migrate studio worker" </dev/null >&2 || true
  [ -n "$old" ] || die "there is no version before it to go back to"
  after=$(applied) || after=unknown
  if [ -n "$from" ] || [ "$after" != "$before" ]; then
    restore=$BACKUP
    echo "The database was changed: it comes back too, as it was before, with posting stopped." >&2
  fi
  echo "Back to $(short "$old") ..." >&2
  bash "$SELF" _start "$old" "$restore" ||
    die "NOTHING RUNS: $(short "$old") did not start either. The data is in the backup $BACKUP; see: media.sh logs studio"
  show
  die "$(short "$new") did not start. $(short "$old") runs again, with its data."
}

# An older version may not work with what a newer one made of the database.
ask_if_older() { # <version that runs> <the one wanted>
  local lost backup
  lost=$(comm -23 <(migrations "$1") <(migrations "$2"))
  [ -n "$lost" ] || return 0
  backup=$(vm "cd $BACKUPS 2>/dev/null && grep -l '^${2%% *}' ./*.version | sort | tail -1 | sed 's/^..//;s/\.version\$//'" </dev/null) || true
  echo "WARNING: $(short "$2") does not know these changes of the database:" >&2
  echo "  ${lost//$'\n'/$'\n'  }" >&2
  echo "It may not work with the data of now, even if it starts. If it does not start," >&2
  echo "$(short "$1") comes back by itself." >&2
  if [ -n "$backup" ]; then
    echo "Sure is only: media.sh restore $backup" >&2
    echo "That is $(short "$2") with its own data. What was made since is lost." >&2
  fi
  confirm back
}

digest_of() { # image reference with tag; nothing if there is none
  local digest
  digest=$(docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}' 2>/dev/null) || return 0
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || die "no digest for $1"
  echo "$digest"
}

# CI on main builds a service only where it changed: its image is then the one
# of the last commit that changed it.
image_of() { # <service> <commit>
  local service=$1 commit=$2 digest changed
  while :; do
    digest=$(digest_of "$REGISTRY/$service:$TAG$(short "$commit")")
    [ -z "$digest" ] || break
    changed=$(cd "$ROOT" && .github/scripts/changed-services.sh "$commit^" "$commit")
    grep -qx "$service=false" <<<"$changed" ||
      die "there is no image of $service for $(short "$commit"); is its $BRANCH run done?"
    commit=$(git -C "$ROOT" rev-parse "$commit^")
  done
  echo "$REGISTRY/$service@$digest"
}

deploy() { # [<version>]
  local sha green list studio worker current version
  git -C "$ROOT" fetch -q origin "$BRANCH"
  sha=$(git -C "$ROOT" rev-parse --verify -q "${1:-origin/$BRANCH}^{commit}") || die "unknown version $1"
  git -C "$ROOT" merge-base --is-ancestor "$sha" "origin/$BRANCH" || die "$(short "$sha") is not on $BRANCH"
  green=$(gh run list -R "$REPOSITORY" --workflow "$BRANCH.yml" --branch "$BRANCH" --commit "$sha" \
    --json conclusion --jq '[.[] | select(.conclusion == "success")] | length')
  [[ "$green" =~ ^[1-9][0-9]*$ ]] || die "the $BRANCH CI run of $(short "$sha") is not green"
  git -C "$ROOT" diff --quiet "$sha" -- deploy ||
    echo "Note: deploy/ of this checkout is not the one of $(short "$sha")." >&2
  list=$(git -C "$ROOT" ls-tree --name-only "$sha" apps/studio/drizzle/ |
    sed -n 's|.*/\(.*\)\.sql$|\1|p' | paste -sd, -)
  studio=$(image_of media-studio "$sha")
  worker=$(image_of media-worker "$sha")
  version="$sha $studio $worker ${list:--} $(profile_hash)"
  current=$(read_state current)
  if [ -n "$current" ]; then
    # Said now rather than after the download; asked again before the stop.
    ! database_runs || refuse_if_busy
    ask_if_older "$current" "$version"
  fi
  if [ -n "$current" ]; then echo "From $(short "$current") to $(short "$sha")."; else echo "First deployment: $(short "$sha")."; fi
  with_secrets _change "$version"
}

back() {
  local current previous
  current=$(read_state current)
  previous=$(read_state previous)
  [ -n "$previous" ] || die "there is no version before this one"
  echo "Back from $(short "$current") to $(short "$previous")."
  ask_if_older "$current" "$previous"
  # The two change places, so that `back` again goes forward.
  with_secrets _change "$previous"
}

backup() {
  local current
  current=$(read_state current)
  [ -n "$current" ] || die "nothing is deployed"
  make_backup "$current" || die "no backup"
}

restore() { # [<name> | <file>]
  local name=${1:-} current version
  if [ -z "$name" ]; then
    echo "On the machine, oldest first (date, time in UTC, version):"
    list_backups | sed 's/^/  /'
    return 0
  fi
  current=$(read_state current)
  [ -n "$current" ] || die "deploy the version of the backup first; then restore it"
  if [ -f "$name" ]; then
    # From the bucket or another machine. It does not say its version: the running one it is.
    local file=$name
    name=$(date -u +%Y%m%dT%H%M%SZ)-upload
    vm "umask 077; mkdir -p $BACKUPS; cat > $BACKUPS/$name.dump" <"$file"
    printf '%s\n' "$current" | vm "umask 077; cat > $BACKUPS/$name.version"
  fi
  [[ "$name" =~ ^[0-9TZ]+-[a-z0-9]+$ ]] || die "no such backup or file: $name"
  version=$(vm "test -f $BACKUPS/$name.dump && cat $BACKUPS/$name.version" </dev/null) || die "no such backup: $name"
  echo "The database becomes the one of $name, with version $(short "$version")."
  echo "What was made since is lost to the Studio (a backup of now is made first)."
  echo "Posting is stopped afterwards: look what went out since, then choose Go on."
  confirm restore
  with_secrets _change "$version" "$name"
}

# --- Look ---------------------------------------------------------------------

show() {
  local current previous
  current=$(read_state current)
  previous=$(read_state previous)
  compose_vm "ps -a --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'" </dev/null
  [ -n "$current" ] && awk '{print "runs:        " $1 "\n  studio     " $2 "\n  worker     " $3}' <<<"$current"
  [ -n "$previous" ] && awk '{print "before:      " $1}' <<<"$previous"
  echo "last backup: $(list_backups | tail -1)"
  vm "df -h --output=pcent,avail /var/lib/docker 2>/dev/null || df -h /" </dev/null | awk 'END {print "disk:        " $1 " used, " $2 " free"}'
}

measure() {
  local name="$STATE/measure"
  vm "mkdir -p $name" </dev/null
  vm "cat > $name/measure.sh" <"$DIR/measure.sh"
  case "${1:-}" in
    start | stop | summary | csv) vm "bash $name/measure.sh $1 $PROJECT $name" </dev/null ;;
    *) die "usage: media.sh measure start|stop|summary|csv" ;;
  esac
}

arguments=()
for argument in "$@"; do
  case "$argument" in
    --anyway) export DEPLOY_ANYWAY=1 ;;
    --yes) export DEPLOY_YES=1 ;;
    *) arguments+=("$argument") ;;
  esac
done
set -- ${arguments[@]+"${arguments[@]}"}
command=${1:-}
[ $# -gt 0 ] && shift
case "$command" in
  deploy) deploy "$@" ;;
  back) back ;;
  backup) backup ;;
  restore) restore "$@" ;;
  _change) change "$@" ;;
  _start) start "$@" ;;
  status) show ;;
  smoke) compose_vm "exec -T worker node smoke/smoke.mjs --require-claude" </dev/null ;;
  logs)
    [[ "${1:-}" =~ ^(traefik|postgres|migrate|studio|worker|volumes|claude|watch)$ ]] ||
      die "usage: media.sh logs traefik|postgres|migrate|studio|worker|claude|watch [-f]"
    if [ "${2:-}" = -f ]; then follow=-f; else follow=; fi
    compose_vm "logs --tail 200 $follow $1" </dev/null
    ;;
  down)
    ! database_runs || refuse_if_busy
    compose_vm "down --remove-orphans" </dev/null
    echo "Stopped and removed. The volumes are kept: database, certificates, logins, drawn scenes."
    ;;
  measure) measure "$@" ;;
  *) die "usage: media.sh deploy [<version>] | back | backup | restore [<name>] | status | logs <service> | smoke | measure <what> | down" ;;
esac
