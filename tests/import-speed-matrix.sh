#!/usr/bin/env bash
# Run only against the disposable :9427 benchmark installation and its pristine dump.
# Usage: bash tests/import-speed-matrix.sh baseline.zip candidate.zip output-directory [fixture ...]
set -euo pipefail
baseline=$(realpath "${1:?supply released WordPress ZIP}")
candidate=$(realpath "${2:?supply immutable candidate ZIP}")
results=$(realpath -m "${3:?supply results directory}")
shift 3
fixtures=("$@")
if (( ${#fixtures[@]} == 0 )); then fixtures=(books-three books-thirty green-valley); fi
data=tests/results/import-speed
mkdir -p "$results"
test -s "$data/pristine.sql"
exec 9> "$data/matrix.lock"
flock -n 9
# All restored DBs/trees belong only to the dedicated lse-speed-* pod.
test "$(podman exec lse-speed-wp php -r 'require "/var/www/html/wp-load.php"; echo home_url();')" = http://127.0.0.1:9427
sha256sum "$baseline" "$candidate" > "$results/builds.sha256"
install_build() {
  podman cp "$1" lse-speed-wp:/tmp/lse-speed-build.zip
  podman exec lse-speed-wp php -r '
    $zip = new ZipArchive;
    if (true !== $zip->open("/tmp/lse-speed-build.zip") ||
        false === $zip->locateName("little-studio-elementor/little-studio-elementor.php") ||
        !$zip->extractTo("/var/www/html/wp-content/plugins")) exit(1);'
  # The PHP process cache must not keep the other build's scripts.
  podman restart lse-speed-wp >/dev/null
  for _ in {1..60}; do
    if curl -fsS http://127.0.0.1:9427/wp-login.php >/dev/null; then return; fi
    sleep 0.5
  done
  return 1
}
restore() {
  podman exec -i lse-speed-db sh -c 'exec mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" lse' < "$1"
  podman exec lse-speed-wp sh -c 'cd /var/www/html/wp-content && rm -rf uploads && install -d -o www-data -g www-data uploads'
  if test -f "$2"; then
    podman exec -i lse-speed-wp tar -C /var/www/html/wp-content -xf - < "$2"
  fi
}
snapshot() {
  podman exec lse-speed-db sh -c 'exec mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --add-drop-table lse' > "$1"
  podman exec lse-speed-wp tar -C /var/www/html/wp-content -cf - uploads > "$2"
}
for ((rep=${LSE_SPEED_FIRST_REPETITION:-1}; rep<=${LSE_SPEED_REPETITIONS:-5}; rep++)); do
  for fixture in "${fixtures[@]}"; do
    builds=(baseline candidate)
    if (( rep % 2 == 0 )); then builds=(candidate baseline); fi
    for condition in cold warm; do
      for build in "${builds[@]}"; do
        tag="$fixture-$build"
        prefix="$results/$tag-$condition-$rep"
        if [[ $build == baseline ]]; then archive=$baseline; else archive=$candidate; fi
        version=$(unzip -p "$archive" little-studio-elementor/little-studio-elementor.php | sed -n 's/^ \* Version: //p')
        if [[ -f "$results/$tag-known-failure.json" && $build == baseline && $fixture == books-thirty ]]; then
          # A deterministic invalid SEO field pauses the old worker for either media condition.
          continue
        fi
        if [[ -s "$prefix.json" ]] && node -e 'const r=require(process.argv[1]); process.exit(r.errors.length || !r.milestonesMs?.finalReportVisible ? 1 : 0)' "$prefix.json"; then continue; fi
        install_build "$archive"
        if [[ $condition == cold ]]; then
          restore "$data/pristine.sql" "$data/pristine-uploads.tar"
        else
          restore "$results/$tag-seed.sql" "$results/$tag-seed.tar"
        fi
        LSE_TEST_VERSION=$version LSE_SPEED_CONDITION=$condition node tests/import-speed.mjs "$data/$fixture.json" "$prefix.json" > "$prefix.log" 2>&1 || {
          cat "$prefix.log" >&2
          if [[ $build == baseline && $fixture == books-thirty ]] && grep -q 'Invalid or oversized text field' "$prefix.log"; then
            cp "$prefix.json" "$results/$tag-known-failure.json"
            continue
          fi
          exit 1
        }
        cat "$prefix.log"
        if [[ $condition == cold && ( $rep == 1 || ! -s "$results/$tag-seed.sql" ) ]]; then snapshot "$results/$tag-seed.sql" "$results/$tag-seed.tar"; fi
      done
    done
  done
done
