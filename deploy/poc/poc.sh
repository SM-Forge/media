#!/usr/bin/env bash
# Deploys and watches the proof of production (docs/POC.md). Runs on the
# owner's computer; everything on the VM goes through $POC_SSH.
#
#   poc.sh deploy <commit of develop>   poc.sh back [--yes]
#   poc.sh status                       poc.sh logs <service> [-f]
#   poc.sh smoke                        (the worker image's own test)
#   poc.sh measure start|stop|summary|csv
#   poc.sh down                         (keeps the volumes)
#
# Settings (environment):
#   POC_SSH   command that runs one shell line on the VM, e.g. "ssh ops@vm"
#   POC_HOST  host name of the Studio
#   POC_DNS_PROJECT_ID  secret manager project of the DNS keys (path /dns, prod)
#   optional: POC_PROJECT, POC_HTTPS_PORT, POC_ACME_CA, POC_ACME_EMAIL,
#   POC_DNS_RESOLVERS, POC_REGISTRY, POC_REPOSITORY, POC_PLATFORM,
#   POC_WORKER_MEMORY, POC_COMPOSE_EXTRA (one more compose file),
#   POC_SOUNDS (the sound library's folder on the VM; without it, no effects),
#   POC_SECRETS=environment (tests: take the values from the environment)
set -euo pipefail

SELF=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
DIR=$(dirname "$SELF")
ROOT=$(cd "$DIR/../.." && pwd)
PROJECT=${POC_PROJECT:-media-poc}
REGISTRY=${POC_REGISTRY:-ghcr.io/sm-forge}
REPOSITORY=${POC_REPOSITORY:-SM-Forge/media}
FIRST_START="media-poc: posting was stopped at the first start"

die() { echo "poc: $*" >&2; exit 1; }

[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "POC_PROJECT: lower case letters, digits, - and _"
[ -n "${POC_SSH:-}" ] || die "POC_SSH is not set"
read -ra SSH <<<"$POC_SSH"
# Paths under the VM user's home.
STATE="media-poc-state/$PROJECT"

vm() { "${SSH[@]}" "$1"; }
compose_vm() { vm "docker compose -p $PROJECT $*"; }
# The rendered file holds the secrets: only ever through a pipe.
compose_file() { printf '%s\n' "$RENDERED" | compose_vm -f - "$*"; }
read_state() { vm "cat $STATE/$1 2>/dev/null || true"; }

# Runs this script again with the secrets in its environment and nothing else
# of this computer's, so that no token of the owner's shell reaches the VM.
with_secrets() {
  if [ "${POC_SECRETS:-infisical}" = environment ]; then
    exec bash "$SELF" "$@"
  fi
  [ -n "${POC_DNS_PROJECT_ID:-}" ] || die "POC_DNS_PROJECT_ID is not set"
  local keep=() name
  for name in PATH HOME USER LANG TMPDIR SSH_AUTH_SOCK INFISICAL_TOKEN INFISICAL_API_URL DOCKER_CONFIG ${!POC_@}; do
    [ -n "${!name:-}" ] && keep+=("$name=${!name}")
  done
  cd "$ROOT"
  exec env -i "${keep[@]}" \
    infisical run --silent --env=staging --path=/media-studio -- \
    infisical run --silent --env=staging --path=/media-worker -- \
    infisical run --silent --projectId="$POC_DNS_PROJECT_ID" --env=prod --path=/dns -- \
    bash "$SELF" "$@"
}

posting_stopped_once() {
  local psql="exec -T postgres psql -U media -d media_media_studio -v ON_ERROR_STOP=1 -tA"
  local mark
  mark=$(compose_vm "$psql -c \"select shobj_description(oid, 'pg_database') from pg_database where datname = current_database()\"")
  if [ "$mark" = "$FIRST_START" ]; then return 0; fi
  # A new database posts by default. Stop it through the Studio's own API,
  # once: a later "Go on" of the owner stays.
  printf '%s\n' \
    "fetch('http://127.0.0.1:8080/api/posting',{method:'PUT',headers:{'content-type':'application/json'},body:'{\"stopped\":true}'})" \
    ".then(async r=>{const b=await r.json();if(!r.ok||b.stopped!==true)throw new Error('status '+r.status)})" \
    ".catch(e=>{console.error(e.message);process.exit(1)})" |
    compose_vm "exec -T studio /nodejs/bin/node -" || die "posting could not be stopped; the worker was not started"
  printf "comment on database media_media_studio is '%s';\n" "$FIRST_START" |
    compose_vm "$psql" >/dev/null
  echo "First start: posting is stopped. It stays so until you choose Go on."
}

# The hash that names the seccomp profile of this checkout on the VM.
profile_hash() { openssl dgst -sha256 -r "$DIR/seccomp-worker.json" | cut -c1-16; }

# The profile has to be a file on the VM before `up`: Compose reads it there.
# Named by its content, so `back` finds the one its version was deployed with.
put_profile() { # <hash of the record, or nothing>
  local hash=${1:-}
  if [ -z "$hash" ] || ! vm "test -f $STATE/seccomp-$hash.json"; then
    hash=$(profile_hash)
    vm "mkdir -p $STATE && cat > $STATE/seccomp-$hash.json" <"$DIR/seccomp-worker.json"
  fi
  # From the VM user's home, where the commands run.
  export POC_SECCOMP="$STATE/seccomp-$hash.json"
}

# up <record> — record: commit studio-image worker-image migrations profile
up() {
  local sha studio worker migrations profile
  read -r sha studio worker migrations profile <<<"$1"
  export POC_STUDIO_IMAGE=$studio POC_WORKER_IMAGE=$worker
  if [ -n "${POC_SOUNDS:-}" ]; then
    [[ "$POC_SOUNDS" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "POC_SOUNDS: an absolute path of the VM"
    vm "test -f $POC_SOUNDS/sounds.json && test -d $POC_SOUNDS/online" ||
      die "POC_SOUNDS: the VM's folder needs sounds.json and an empty folder online/"
  fi
  put_profile "$profile"
  # Made anew at each deployment and set in the database below: nothing to keep,
  # nothing to lose, nothing in Git.
  POC_DB_PASSWORD=$(openssl rand -hex 32)
  export POC_DB_PASSWORD
  local files=(-f "$DIR/compose.yaml")
  [ -n "${POC_COMPOSE_EXTRA:-}" ] && files+=(-f "$POC_COMPOSE_EXTRA")
  RENDERED=$(docker compose --env-file /dev/null -p "$PROJECT" "${files[@]}" config)

  # Before anything changes: a download that fails leaves what runs as it is.
  echo "claude ..."
  compose_file "run --rm -T --no-deps --quiet-pull claude" ||
    die "claude could not be installed; nothing was changed"
  echo "Database ..."
  compose_file "up -d --wait --wait-timeout 180 --quiet-pull postgres"
  printf "alter user media password '%s';\n" "$POC_DB_PASSWORD" |
    compose_vm "exec -T postgres psql -U media -d media_media_studio -v ON_ERROR_STOP=1 -q"
  echo "Migration and Studio ..."
  compose_file "up -d --wait --wait-timeout 300 --quiet-pull studio" ||
    die "the Studio did not become healthy; see: poc.sh logs migrate / logs studio"
  posting_stopped_once
  echo "Worker and Traefik ..."
  compose_file "up -d --wait --wait-timeout 600 --quiet-pull --remove-orphans" ||
    die "not everything became healthy; see: poc.sh status"
}

# save <new record>: the running one becomes the previous one.
save() {
  local current
  current=$(read_state current)
  vm "mkdir -p $STATE"
  if [ -n "$current" ] && [ "$current" != "$1" ]; then
    printf '%s\n' "$current" | vm "cat > $STATE/previous"
  fi
  printf '%s\n' "$1" | vm "cat > $STATE/current"
}

show() {
  local current previous
  current=$(read_state current)
  previous=$(read_state previous)
  compose_vm "ps -a --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'"
  [ -n "$current" ] && awk '{print "runs:     " $1 "\n  studio  " $2 "\n  worker  " $3}' <<<"$current"
  [ -n "$previous" ] && awk '{print "previous: " $1}' <<<"$previous"
  return 0
}

digest_of() { # image reference with tag
  local digest
  digest=$(docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}') || die "no image $1"
  [[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]] || die "no digest for $1"
  echo "$digest"
}

deploy() {
  [ $# -eq 1 ] || die "usage: poc.sh deploy <commit of develop>"
  local sha green migrations studio worker
  git -C "$ROOT" fetch -q origin develop || true
  sha=$(git -C "$ROOT" rev-parse --verify -q "$1^{commit}") || die "unknown commit $1"
  green=$(gh run list -R "$REPOSITORY" --workflow develop.yml --branch develop --commit "$sha" \
    --json conclusion --jq '[.[] | select(.conclusion == "success")] | length')
  [[ "$green" =~ ^[1-9][0-9]*$ ]] || die "the develop CI run of ${sha:0:7} is not green"
  migrations=$(git -C "$ROOT" ls-tree --name-only "$sha" apps/studio/drizzle/ |
    sed -n 's|.*/\(.*\)\.sql$|\1|p' | paste -sd, -)
  studio="$REGISTRY/media-studio@$(digest_of "$REGISTRY/media-studio:develop-${sha:0:7}")"
  worker="$REGISTRY/media-worker@$(digest_of "$REGISTRY/media-worker:develop-${sha:0:7}")"
  with_secrets _deploy "$sha $studio $worker ${migrations:--} $(profile_hash)"
}

back() {
  local current previous lost
  current=$(read_state current)
  previous=$(read_state previous)
  [ -n "$previous" ] || die "there is no version before this one"
  # Migrations the running version has and the one before does not.
  lost=$(comm -23 <(awk '{print $4}' <<<"$current" | tr , '\n' | sort) \
    <(awk '{print $4}' <<<"$previous" | tr , '\n' | sort))
  echo "Back from ${current:0:7} to ${previous:0:7}."
  if [ -n "$lost" ]; then
    echo "WARNING: database migrations lie between these versions:" >&2
    echo "  ${lost//$'\n'/$'\n'  }" >&2
    echo "The database is NOT taken back. The older Studio may not work with it." >&2
    if [ "${1:-}" != --yes ]; then
      local answer=
      read -rp "Type back to go on: " answer || true
      [ "$answer" = back ] || die "nothing changed"
    fi
  fi
  with_secrets _back "$previous"
}

measure() {
  local name="$STATE/measure"
  vm "mkdir -p $name"
  vm "cat > $name/measure.sh" <"$DIR/measure.sh"
  case "${1:-}" in
    start | stop | summary | csv) vm "bash $name/measure.sh $1 $PROJECT $name" ;;
    *) die "usage: poc.sh measure start|stop|summary|csv" ;;
  esac
}

command=${1:-}
[ $# -gt 0 ] && shift
case "$command" in
  deploy) deploy "$@" ;;
  back) back "$@" ;;
  _deploy) up "$1"; save "$1"; show ;;
  # The two records change places, so that `back` again goes forward.
  _back) up "$1"; save "$1"; show ;;
  status) show ;;
  smoke) compose_vm "exec -T worker node smoke/smoke.mjs --require-claude" ;;
  logs)
    [[ "${1:-}" =~ ^(traefik|postgres|migrate|studio|worker|volumes|claude)$ ]] ||
      die "usage: poc.sh logs traefik|postgres|migrate|studio|worker|claude [-f]"
    if [ "${2:-}" = -f ]; then follow=-f; else follow=; fi
    compose_vm "logs --tail 200 $follow $1"
    ;;
  down)
    compose_vm "down --remove-orphans"
    echo "Stopped and removed. The volumes are kept: database, certificates, logins, drawn scenes."
    ;;
  measure) measure "$@" ;;
  *) die "usage: poc.sh deploy <commit> | back | status | logs <service> | smoke | measure <what> | down" ;;
esac
