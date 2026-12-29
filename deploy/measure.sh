#!/usr/bin/env bash
# Runs on the VM (media.sh measure): memory and processor of each container,
# clock and traffic, every 5 seconds into a CSV. It reads the kernel's files,
# so it costs almost nothing; `docker stats` would cost a measurable part.
# usage: measure.sh start|stop|summary|csv|run <compose project> <folder>
set -euo pipefail
[ $# -eq 3 ] || { echo "usage: measure.sh start|stop|summary|csv <project> <folder>" >&2; exit 1; }
what=$1 project=$2 folder=$3
pidfile=$folder/pid
csv=$folder/samples.csv
EVERY=${DEPLOY_MEASURE_EVERY:-5}

running() {
  local line
  [ -f "$pidfile" ] && line=$(tr '\0' ' ' 2>/dev/null <"/proc/$(cat "$pidfile")/cmdline") &&
    [[ "$line" == *"measure.sh run $project "* ]]
}

# Sets ids[] and names[] of the running containers.
containers() {
  local id name
  ids=() names=()
  while read -r id name; do
    ids+=("$id") names+=("$name")
  done < <(docker ps --no-trunc --filter "label=com.docker.compose.project=$project" \
    --format '{{.ID}} {{.Label "com.docker.compose.service"}}')
}

cgroup() {
  local d
  for d in "/sys/fs/cgroup/system.slice/docker-$1.scope" "/sys/fs/cgroup/docker/$1"; do
    [ -r "$d/memory.current" ] && { echo "$d"; return; }
  done
  return 1
}

value() { awk -v key="$2" '$1 == key { print $2 }' "$1" 2>/dev/null; }

run() {
  local -A cpu_before=()
  local n=0 before=0 now i dir used current usage percent oom busy total steal busy_before=0 total_before=0 steal_before=0
  local mhz rx tx available all
  echo "time,service,memory_bytes,memory_with_cache_bytes,cpu_percent,oom_kills,mhz,steal_percent,rx_bytes,tx_bytes" >"$csv"
  while true; do
    # The list of containers is asked for twice a minute only.
    ((n % 6 == 0)) && containers
    n=$((n + 1))
    now=${EPOCHREALTIME/[.,]/}
    for i in "${!ids[@]}"; do
      dir=$(cgroup "${ids[$i]}") || continue
      current=$(cat "$dir/memory.current" 2>/dev/null) || continue
      # As `docker stats` counts: without the file cache that can be dropped.
      used=$((current - $(value "$dir/memory.stat" inactive_file)))
      usage=$(value "$dir/cpu.stat" usage_usec)
      oom=$(value "$dir/memory.events" oom_kill)
      percent=
      # A restarted container counts from zero again.
      if [ -n "${cpu_before[${ids[$i]}]:-}" ] && ((usage >= cpu_before[${ids[$i]}])); then
        percent=$(awk "BEGIN { printf \"%.1f\", 100 * ($usage - ${cpu_before[${ids[$i]}]}) / ($now - $before) }")
      fi
      cpu_before[${ids[$i]}]=$usage
      echo "$((now / 1000000)),${names[$i]},$used,$current,$percent,$oom,,,," >>"$csv"
    done
    # The whole VM. 100 percent is all its processors.
    read -r busy total steal < <(awk '/^cpu / { t = 0; for (i = 2; i <= 9; i++) t += $i; print t - $5 - $6, t, $9; exit }' /proc/stat)
    percent='' used_steal=''
    if ((total_before > 0 && total > total_before)); then
      percent=$(awk "BEGIN { printf \"%.1f\", 100 * ($busy - $busy_before) / ($total - $total_before) }")
      used_steal=$(awk "BEGIN { printf \"%.1f\", 100 * ($steal - $steal_before) / ($total - $total_before) }")
    fi
    busy_before=$busy total_before=$total steal_before=$steal
    # In a VM this is often the base clock; the real one is seen on the host.
    mhz=$(awk -F: '/^cpu MHz/ { s += $2; c++ } END { if (c) printf "%d", s / c }' /proc/cpuinfo)
    all=$(value /proc/meminfo MemTotal:)
    available=$(value /proc/meminfo MemAvailable:)
    # What leaves or reaches the VM: not the loopback, Docker's own or the tunnel
    # (its packets are counted on the card that carries them).
    read -r rx tx < <(awk 'NR > 2 { sub(/:/, ": "); if ($1 !~ /^(lo|docker|br-|veth|wt)/) { r += $2; t += $10 } }
      END { printf "%.0f %.0f\n", r, t }' /proc/net/dev)
    echo "$((now / 1000000)),vm,$(((all - available) * 1024)),,$percent,,$mhz,$used_steal,$rx,$tx" >>"$csv"
    before=$now
    sleep "$EVERY"
  done
}

summary() {
  [ -s "$csv" ] || { echo "nothing measured yet" >&2; exit 1; }
  awk -F, '
    NR == 1 { next }
    { if (!start) start = $1; end = $1; s = $2
      mib = $3 / 1048576
      if (mib > peak[s]) peak[s] = mib
      sum[s] += mib; n[s]++
      if ($5 != "") { if ($5 > cpeak[s]) cpeak[s] = $5; csum[s] += $5; cn[s]++ }
      if ($6 > oom[s]) oom[s] = $6 }
    s == "vm" { if ($7 != "") { if (!low || $7 < low) low = $7; if ($7 > high) high = $7 }
      if ($8 > steal) steal = $8
      if ($9 != "") { if (rx0 == "") { rx0 = $9; tx0 = $10 }; rx1 = $9; tx1 = $10 } }
    END {
      printf "measured: %d s\n", end - start
      printf "%-10s %12s %12s %10s %10s %6s\n", "service", "peak MiB", "average MiB", "peak cpu%", "avg cpu%", "OOM"
      for (s in n) printf "%-10s %12.0f %12.0f %10.1f %10.1f %6d\n", s, peak[s], sum[s] / n[s], cpeak[s], cn[s] ? csum[s] / cn[s] : 0, oom[s]
      printf "(container cpu%%: 100 is one processor; vm: 100 is all)\n"
      printf "clock as the VM sees it: %s; highest steal: %.1f%%\n", high ? low " to " high " MHz" : "unknown", steal
      printf "traffic of the VM: %.1f MB received, %.1f MB sent\n", (rx1 - rx0) / 1e6, (tx1 - tx0) / 1e6
    }' "$csv"
}

case "$what" in
  run) run ;;
  start)
    running && { echo "already measuring" >&2; exit 1; }
    # The last run is kept beside the new one.
    [ -f "$csv" ] && mv "$csv" "$folder/samples-$(date -u +%Y%m%dT%H%M%SZ).csv"
    nohup bash "$0" run "$project" "$folder" >"$folder/run.log" 2>&1 </dev/null &
    echo $! >"$pidfile"
    echo "measuring every $EVERY s"
    ;;
  stop)
    if running; then kill "$(cat "$pidfile")"; fi
    rm -f "$pidfile"
    summary
    ;;
  summary) summary ;;
  csv) cat "$csv" ;;
  *) echo "usage: measure.sh start|stop|summary|csv <project> <folder>" >&2; exit 1 ;;
esac
