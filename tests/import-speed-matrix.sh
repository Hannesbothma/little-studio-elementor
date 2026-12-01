#!/usr/bin/env bash
# Run only against the disposable :9427 benchmark installation and its pristine dump.
# Install tests/fixture.php and tests/import-speed-probe.php as mu-plugins in this lab.
# Save its initial empty Media Library database to tests/results/import-speed/pristine.sql.
# Freeze Books: python3 tests/import-speed-fixture.py tests/results/import-speed
# Freeze another site: python3 tests/import-speed-fixture.py --wordpress URL tests/results/import-speed/green-valley.json
# Run: bash tests/import-speed-matrix.sh baseline.zip candidate.zip output-directory [fixture ...]
# Report: node tests/import-speed-summary.mjs output-directory
# Optional LSE_SPEED_DELIVERY=http includes WordPress fetching and discovery.
set -euo pipefail
baseline=$(realpath "${1:?supply released WordPress ZIP}")
candidate=$(realpath "${2:?supply immutable candidate ZIP}")
results=$(realpath -m "${3:?supply results directory}")
shift 3
fixtures=("$@")
if (( ${#fixtures[@]} == 0 )); then fixtures=(books-three books-thirty green-valley); fi
data=tests/results/import-speed
seed_dir=${LSE_SPEED_SEED_DIR:-$data}
wp_container=${LSE_SPEED_CONTAINER:-lse-speed-wp}
db_container=${LSE_SPEED_DB:-lse-speed-db}
site_url=${LSE_TEST_URL:-http://127.0.0.1:9427}
[[ $wp_container =~ ^lse-speed-[a-z0-9-]+$ && $db_container =~ ^lse-speed-[a-z0-9-]+$ ]]
[[ $site_url =~ ^http://127\.0\.0\.1:[0-9]+$ ]]
mkdir -p "$results"
test -s "$seed_dir/pristine.sql"
exec 9> "$seed_dir/matrix.supervisor.lock"
flock -n 9
# The full Green Valley capture and responsive editors need several GB. Run
# at most one copy across the local native labs, outside the timed interval.
exec 8> "${TMPDIR:-/tmp}/lse-speed-green-valley.lock"
podman() {
  # A restarted container's long-lived conmon inherits open descriptors.
  # Keep both locks with the matrix shell, so a later resume can acquire them.
  command podman "$@" 8>&- 9>&-
}
# All restored DBs/trees belong only to the dedicated lse-speed-* pod.
test "$(podman exec "$wp_container" php -r 'require "/var/www/html/wp-load.php"; echo home_url();')" = "$site_url"
builds_file="$results/builds.sha256"
hashes=$(sha256sum "$baseline" "$candidate")
if [[ -s $builds_file ]] &&
   ! diff -q <(cut -d' ' -f1 "$builds_file") <(cut -d' ' -f1 <<< "$hashes") >/dev/null; then
  echo "This benchmark directory records a different ZIP pair. Use a new results directory." >&2
  exit 1
fi
printf '%s\n' "$hashes" > "$builds_file"
install_build() {
  podman cp "$1" "$wp_container:/tmp/lse-speed-build.zip"
  podman exec "$wp_container" php -r '
    $zip = new ZipArchive;
    if (true !== $zip->open("/tmp/lse-speed-build.zip") ||
        false === $zip->locateName("little-studio-elementor/little-studio-elementor.php") ||
        !$zip->extractTo("/var/www/html/wp-content/plugins")) exit(1);'
  # The PHP process cache must not keep the other build's scripts.
  podman restart "$wp_container" >/dev/null
  for _ in {1..60}; do
    if curl -fsS "$site_url/wp-login.php" >/dev/null; then return; fi
    sleep 0.5
  done
  return 1
}
restore() {
  podman exec -i "$db_container" sh -c 'exec mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" lse' < "$1"
  podman exec "$wp_container" sh -c 'cd /var/www/html/wp-content && rm -rf uploads && install -d -o www-data -g www-data uploads'
  if test -f "$2"; then
    podman exec -i "$wp_container" tar -C /var/www/html/wp-content -xf - < "$2"
  fi
}
snapshot() {
  podman exec "$db_container" sh -c 'exec mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --add-drop-table lse' > "$1"
  podman exec "$wp_container" tar -C /var/www/html/wp-content -cf - uploads > "$2"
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
        if [[ -f "$results/$tag-known-failure.json" && $build == baseline && $version == 0.12.31 && $fixture == books-thirty ]]; then
          # A deterministic invalid SEO field pauses the old worker for either media condition.
          continue
        fi
        if [[ -s "$prefix.json" ]] && node -e 'const r=require(process.argv[1]); process.exit(r.errors.length || !r.milestonesMs?.finalReportVisible || !r.pages || !r.viewportComparisons?.length ? 1 : 0)' "$prefix.json"; then continue; fi
        if [[ $fixture == green-valley ]]; then flock 8; fi
        install_build "$archive"
        if [[ $condition == cold ]]; then
          restore "$seed_dir/pristine.sql" "$seed_dir/pristine-uploads.tar"
        else
          restore "$results/$tag-seed.sql" "$results/$tag-seed.tar"
        fi
        LSE_TEST_VERSION=$version LSE_SPEED_BUILD_SHA256=$(sha256sum "$archive" | cut -d' ' -f1) LSE_SPEED_CONDITION=$condition node tests/import-speed.mjs "$data/$fixture.json" "$prefix.json" > "$prefix.log" 2>&1 || {
          cat "$prefix.log" >&2
          if [[ $build == baseline && $version == 0.12.31 && $fixture == books-thirty ]] && grep -q 'Invalid or oversized text field' "$prefix.log"; then
            cp "$prefix.json" "$results/$tag-known-failure.json"
            continue
          fi
          exit 1
        }
        cat "$prefix.log"
        if [[ $condition == cold && ( $rep == 1 || ! -s "$results/$tag-seed.sql" ) ]]; then snapshot "$results/$tag-seed.sql" "$results/$tag-seed.tar"; fi
        if [[ $fixture == green-valley ]]; then flock -u 8; fi
      done
    done
  done
done
