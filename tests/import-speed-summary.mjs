import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const directory = process.argv[2];
assert(directory, "Pass a matrix result directory.");
const rows = new Map();
const failed = [];
const inputDigests = new Map();
for (const name of (await readdir(directory)).sort()) {
  const filename = join(directory, name);
  if (name.endsWith("-known-failure.json")) {
    const result = JSON.parse(await readFile(filename, "utf8"));
    failed.push({
      filename: name,
      errors: result.errors,
      milestonesMs: result.milestonesMs,
    });
    continue;
  }
  const match = name.match(
    /^(.+)-(baseline|candidate)-(cold|warm)-(\d+)\.json$/,
  );
  if (!match) continue;
  const [, fixture, build, condition] = match;
  const result = JSON.parse(await readFile(filename, "utf8"));
  assert.equal(
    result.fixtureDigest,
    inputDigests.get(fixture) || result.fixtureDigest,
  );
  inputDigests.set(fixture, result.fixtureDigest);
  // The runner writes an intermediate file at report-ready while it checks previews.
  if (!result.pages || !result.viewportComparisons || result.errors.length) {
    if (result.errors.length)
      failed.push({
        filename: name,
        errors: result.errors,
        milestonesMs: result.milestonesMs,
      });
    continue;
  }
  const key = [fixture, condition, build].join("/");
  if (!rows.has(key)) rows.set(key, []);
  rows.get(key).push({ file: name, result });
}

function range(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    median:
      sorted.length % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2,
    min: sorted[0],
    max: sorted.at(-1),
  };
}
const cases = {};
for (const [key, runs] of rows) {
  const { result: first } = runs[0];
  const timings = {};
  for (const field of [
    "firstDraftSaved",
    "firstEditableControls",
    "allDraftsSaved",
    "finalReportVisible",
  ]) {
    timings[field] = range(
      runs.map(({ result }) => result.milestonesMs[field]),
    );
  }
  const uploaded = runs
    .filter(({ result }) => result.requests)
    .map(
      ({ result }) =>
        (result.requests.lse_asset?.fileBytes || 0) +
        (result.requests.lse_assets?.fileBytes || 0),
    );
  cases[key] = {
    sampleCount: runs.length,
    timingsMs: timings,
    verified: {
      pages: first.pages.length,
      files: first.files,
      nativeWidgets: first.pages.reduce((s, p) => s + p.widgets, 0),
      htmlWidgets: first.pages.reduce((s, p) => s + p.fallbacks, 0),
      editControl: runs.every(({ result }) => result.nativeEditVerified),
      savedEdit: runs.some(({ result }) => result.persistedNativeEdit),
      localResourceFailures: [
        ...new Set(runs.flatMap(({ result }) => result.failedLocalResources)),
      ],
    },
    mediaRequestBodyBytes: uploaded.length ? range(uploaded) : null,
    viewportComparisons: first.viewportComparisons.map((v) => ({
      source: v.source,
      width: v.width,
      percentDifferentFromSource: v.viewportPixels.percentDifferent,
      overflow: v.saved.overflow,
      originalOverflow: v.original.overflow,
    })),
    files: runs.map((r) => r.file),
  };
}
const summary = {
  cases,
  failed,
  fixtureDigests: Object.fromEntries(inputDigests),
};
await writeFile(
  join(directory, "summary.json"),
  JSON.stringify(summary, null, 2),
);
for (const [key, value] of Object.entries(cases)) {
  console.log(
    key,
    "n=" + value.sampleCount,
    ...Object.entries(value.timingsMs).map(
      ([k, v]) => k + "=" + (v.median / 1000).toFixed(2) + "s",
    ),
    "media=" + JSON.stringify(value.mediaRequestBodyBytes),
  );
}
