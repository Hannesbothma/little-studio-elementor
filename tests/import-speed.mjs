import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { handleEditorPrompts } from "./editor-prompts.mjs";
import { verifySavedPreviews } from "./import-speed-fidelity.mjs";

// Targets a disposable native WordPress site with the fixture and probe mu-plugins.
// Run: node tests/import-speed.mjs frozen-capture.json measurement.json
const [fixturePath, destination] = process.argv.slice(2);
assert(
  fixturePath && destination,
  "Supply a frozen capture and a result path.",
);
const root = process.env.LSE_TEST_URL || "http://127.0.0.1:9427";
const admin = root + "/wp-admin/admin.php?page=little-studio-elementor";
const container = process.env.LSE_SPEED_CONTAINER || "lse-speed-wp";
assert(["127.0.0.1", "localhost"].includes(new URL(root).hostname));
assert(
  /^lse-speed-[a-z0-9-]+$/.test(container),
  "A disposable speed lab is required.",
);
const raw = await readFile(fixturePath);
const input = JSON.parse(raw);
const manualSelection = process.env.LSE_SPEED_SELECT_TWO === "1";
if (manualSelection) {
  const index = input.records.findIndex(
    (item) =>
      item.kind === "page" &&
      /\/catalogue\/[^/]+_\d+\/index\.html$/.test(item.url),
  );
  assert(index >= 0, "This check needs the frozen Books catalogue.");
  const [detail] = input.records.splice(index, 1);
  input.records.unshift(detail);
  input.source = detail.url;
}
const expectedPages = manualSelection
  ? 2
  : new Set(
      input.records
        .filter((item) => item.kind === "page")
        .map((item) => item.url),
    ).size;
const httpReplay = process.env.LSE_SPEED_DELIVERY === "http";
const output = {
  source: input.source,
  fixtureDigest: createHash("sha256").update(raw).digest("hex"),
  ...(process.env.LSE_SPEED_BUILD_SHA256 && { buildDigest: process.env.LSE_SPEED_BUILD_SHA256 }),
  expectedPages,
  condition: process.env.LSE_SPEED_CONDITION || "unspecified",
  captureDelivery: httpReplay
    ? "Frozen HTTP replay through WordPress URL discovery and fetch"
    : "Frozen record replay, excludes external network time",
  milestonesMs: {},
  errors: [],
};
const exec = promisify(execFile);
const runInLab = (args) =>
  exec("podman", ["exec", "--user", "www-data", container, ...args], {
    timeout: 90000,
    maxBuffer: 1048576,
  });
const user = process.env.LSE_TEST_USER || "bench";
const password = (
  await readFile(
    process.env.LSE_TEST_PASSWORD_FILE || "/tmp/lse-benchmark-9427-pass",
    "utf8",
  )
).trim();
const startedAt = () => Math.round(performance.now() - start);
let start = 0;
await mkdir(dirname(destination), { recursive: true });
const save = () => writeFile(destination, JSON.stringify(output, null, 2));
function mark(key) {
  if (key in output.milestonesMs) return;
  output.milestonesMs[key] = startedAt();
  console.log(key, output.milestonesMs[key]);
}
const batches = new Map();
let from = 0,
  group = [],
  bytes = 0;
function addBatch() {
  if (!group.length) return;
  batches.set(from, { seq: from + group.length, records: group });
  from += group.length;
  group = [];
  bytes = 0;
}
for (const item of input.records) {
  if (
    group.length &&
    (bytes + item.data.length > 1600000 || group.length >= 20)
  )
    addBatch();
  group.push(item);
  bytes += item.data.length;
}
addBatch();
const browser = await chromium.launch({
  executablePath: process.env.LSE_CHROMIUM,
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
const page = await context.newPage();
let cronActive = false,
  scheduler,
  editorCheck,
  id;
const scanId = randomUUID().replaceAll("-", "");
const startCron = () => {
  cronActive = true;
  scheduler = (async () => {
    while (cronActive) {
      await runInLab(["php", "/var/www/html/wp-cron.php"]);
      if (cronActive) await sleep(700);
    }
  })().catch((e) => {
    output.errors.push("cron: " + e.message);
  });
};
try {
  // A warm run must still create a new job, even for the identical capture.
  // Clearing only the current user's last-job pointer retains all cached media.
  if (!process.env.LSE_SPEED_VERIFY_JOB) {
    const initial = await runInLab([
      "php",
      "-r",
      'require "/var/www/html/wp-load.php"; $user=get_user_by("login",$argv[1]); if (!$user) exit(2); delete_user_meta($user->ID,"_lse_last_job"); echo (int)wp_count_posts("attachment")->inherit;',
      user,
    ]);
    output.attachmentsAtStart = Number(initial.stdout);
    if (output.condition === "cold") assert.equal(output.attachmentsAtStart, 0);
  }
  await page.goto(root + "/wp-login.php");
  await page.locator("#user_login").fill(user);
  await page.locator("#user_pass").fill(password);
  await Promise.all([
    page.waitForURL("**/wp-admin/**"),
    page.locator("#wp-submit").click(),
  ]);
  await page.goto(admin);
  await page.waitForFunction(
    () => window.LSEAdmin && window.LSEManage && !LSEManage.busy,
  );
  const { ajax, nonce, ...versions } = await page.evaluate(() => ({
    ajax: LSE_CONFIG.ajax,
    nonce: LSE_CONFIG.nonce,
    version: LSE_CONFIG.version,
    wordpress: LSE_CONFIG.wordpress,
    elementor: LSE_CONFIG.elementor,
    pro: LSE_CONFIG.pro,
  }));
  output.versions = versions;
  if (process.env.LSE_TEST_VERSION)
    assert.equal(versions.version, process.env.LSE_TEST_VERSION);
  async function rpc(name, payload) {
    const response = await context.request.post(ajax, {
      multipart: {
        action: "lse_" + name,
        nonce,
        payload: JSON.stringify(payload),
      },
      timeout: 60000,
    });
    try {
      const result = await response.json();
      assert(result.success, JSON.stringify(result.data).slice(0, 800));
      return result.data;
    } finally {
      await response.dispose();
    }
  }
  if (process.env.LSE_SPEED_VERIFY_JOB) {
    Object.assign(output, JSON.parse(await readFile(destination, "utf8")));
    assert.deepEqual(
      output.versions,
      versions,
      "The live lab differs from the recorded build",
    );

    assert.equal(
      output.fixtureDigest,
      createHash("sha256").update(raw).digest("hex"),
    );
    const saved = await rpc("status", { job: output.job });
    assert.equal(saved.state, "ready");
    assert(output.nativeEditVerified, "No completed timed editor check to verify.");
    if (output.errors.length) {
      (output.verificationHistory ||= []).push([...output.errors]);
      output.errors = [];
    }
    await verifySavedPreviews({
      browser,
      context,
      input,
      job: saved,
      rpc,
      output,
      destination,
    });
  } else {
    // Only capture delivery is replayed. All packaging, conversion, media uploads,
    // page staging, WordPress worker saves and final reporting are the plugin's code.
    await context.route("**/__lse-speed-batches/*", (route) => {
      const seq = Number(
        new URL(route.request().url()).pathname.split("/").pop(),
      );
      const batch = batches.get(seq);
      assert(batch, "Unexpected capture cursor " + seq);
      const done = batch.seq === input.records.length;
      return route.fulfill({
        json: {
          ...batch,
          done,
          message: "Replaying captured resources",
          ...(done
            ? {
                warnings: input.warnings || [],
                truncated: !!input.truncated,
                failed_resources: input.failed_resources || [],
              }
            : {}),
        },
      });
    });
    async function bindReplay(tab) {
      await tab.evaluate((capture) => {
        const original = LSEAdmin.request;
        LSEAdmin.request = (name, data, ...other) => {
          if (name === "capture_start")
            return Promise.resolve({ capture, background: true });
          if (data?.capture === capture) {
            if (name === "capture_delivery" || name === "capture_batch")
              return fetch("/__lse-speed-batches/" + data.seq).then((r) =>
                r.json(),
              );
            if (["capture_restart_worker", "capture_cancel"].includes(name))
              return Promise.resolve({});
          }
          return original(name, data, ...other);
        };
      }, scanId);
    }
    await page.evaluate(() => {
      window.lseSpeedRequests = {};
      const original = window.fetch;
      window.fetch = function (...args) {
        const form = args[1]?.body;
        if (form instanceof FormData) {
          const action = form.get("action") || "";
          if (action.startsWith("lse_")) {
            const total = (window.lseSpeedRequests[action] ||= {
              requests: 0,
              fileBytes: 0,
            });
            total.requests++;
            for (const value of form.values()) {
              if (value instanceof File) total.fileBytes += value.size;
            }
          }
        }
        return original.apply(this, args);
      };
    });
    if (httpReplay) {
      const folder = await mkdtemp("/tmp/lse-speed-http-");
      try {
        const index = {};
        for (const [n, item] of input.records.entries()) {
          const file = String(n);
          index[item.url] = { type: item.type, file };
          if (item.requested && item.requested !== item.url)
            index[item.requested] = { location: item.url };
          await writeFile(
            folder + "/" + file,
            Buffer.from(item.data, "base64"),
          );
        }
        await writeFile(folder + "/index.json", JSON.stringify(index));
        await exec("podman", [
          "exec",
          container,
          "mkdir",
          "-p",
          "/tmp/lse-speed-http",
        ]);
        await exec("podman", [
          "cp",
          folder + "/.",
          container + ":/tmp/lse-speed-http",
        ]);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    } else {
      await bindReplay(page);
    }
    await page.evaluate(() => {
      window.lseSpeedCaptureEvents = [];
      const request = LSEAdmin.request;
      LSEAdmin.request = async function (name, payload, ...more) {
        const response = await request.call(this, name, payload, ...more);
        if (
          ["capture_batch", "capture_delivery"].includes(name) &&
          Array.isArray(response.records) &&
          !response.waiting
        ) {
          window.lseSpeedCaptureEvents.push({
            at: performance.now(),
            seq: response.seq,
            records: response.records.length,
            seedReady: !!response.seed_ready,
            done: !!response.done,
          });
        }
        return response;
      };
    });
    await page.locator("[data-export-open]").first().click();
    await page.locator("#lse-capture-url").fill(input.source);
    let selected;
    if (httpReplay) startCron();
    const captureClock = await page.evaluate(() => performance.now());
    start = performance.now();
    if (manualSelection) {
      await page.evaluate(() => {
        const original = LSEConverter.convert;
        window.lseSpeedConvertedURLs = [];
        LSEConverter.convert = async (project, page, ...options) => {
          if (!page.elementor) {
            lseSpeedConvertedURLs.push(page.url);
            if (lseSpeedConvertedURLs.length === 2)
              await new Promise((resolve) => {
                window.lseSpeedReleaseConversion = resolve;
              });
          }
          return original(project, page, ...options);
        };
      });
      await page.locator("#lse-capture-start").click();
      await page.locator("#lse-review").waitFor({ timeout: 120000 });
      const all = page.locator("[data-page-key]");
      output.pagesOffered = await all.count();
      assert.equal(output.pagesOffered, 30);
      assert.deepEqual(await page.evaluate(() => lseSpeedConvertedURLs), []);
      await page.locator("#lse-all").uncheck();
      await all.nth(0).check();
      await all.nth(1).check();
      await page.locator("#lse-import-background").click();
    } else await page.locator("#lse-capture-import").click();
    let previousStatus;
    const deadline =
      start + Number(process.env.LSE_SPEED_TIMEOUT_MS || 1800000);
    while (performance.now() < deadline) {
      const ui = await page.evaluate(() => ({
        job: LSECapture.streamJob || LSEAdmin.job?.id,
        earlyLink: [...document.querySelectorAll("[data-lse-early-draft]")]
          .find((link) => link.getClientRects().length)
          ?.getAttribute("href"),
        busy: LSEAdmin.busy,
        reportVisible: !!document
          .getElementById("lse-final-report")
          ?.getClientRects().length,
        problem: !document.querySelector("#lse-capture-copy").hidden
          ? document.querySelector("#lse-capture-status").textContent
          : !document.querySelector("#lse-error-item").hidden
            ? document.querySelector("#lse-error-item-location").textContent
            : "",
        phase: LSECapture.busy
          ? document.querySelector("#lse-capture-status").textContent
          : document.querySelector("#lse-current").textContent,
      }));
      if (ui.problem) throw Error(ui.problem);
      if (ui.phase && previousStatus !== ui.phase) {
        (output.phases ||= []).push({ ms: startedAt(), message: ui.phase });
        previousStatus = ui.phase;
      }
      if (ui.job && !id) {
        id = ui.job;
        output.job = id;
        mark("jobAllocated");
        if (!cronActive) startCron();
      }
      if (id) {
        const progress = await rpc("speed_progress", { job: id });
        if (ui.earlyLink && !output.earlyEditorLink) {
          output.earlyEditorLink = ui.earlyLink;
          mark("earlyEditorLinkVisible");
        }
        if (ui.reportVisible && ui.job === id)
          assert.equal(
            progress.state,
            "ready",
            "Report appeared before saved import completion",
          );
        if (progress.saved && !editorCheck) {
          mark("firstDraftSaved");
          editorCheck = (async () => {
            const edit = await context.newPage();
            try {
              let editURL = progress.first.edit_url;
              if (httpReplay && versions.version === "0.12.34") {
                const link = page
                  .locator("[data-lse-early-draft]:visible")
                  .first();
                await link.waitFor({ timeout: 60000 });
                editURL = await link.getAttribute("href");
                assert.equal(editURL, progress.first.edit_url);
                output.earlyEditorLink = editURL;
                mark("earlyEditorLinkVisible");
              }
              if (manualSelection) {
                const link = page
                  .locator("[data-lse-early-draft]:visible")
                  .first();
                await link.waitFor({ timeout: 30000 });
                editURL = await link.getAttribute("href");
                assert.equal(editURL, progress.first.edit_url);
                await page.waitForFunction(
                  () => !!window.lseSpeedReleaseConversion,
                );
                assert.equal(
                  (await rpc("speed_progress", { job: id })).saved,
                  1,
                );
              }
              assert.equal(
                (
                  await edit.goto(editURL, {
                    waitUntil: "domcontentloaded",
                  })
                ).status(),
                200,
              );
              const canvas = edit.frameLocator("#elementor-preview-iframe");
              const heading = canvas
                .locator(".elementor-widget-heading")
                .first();
              await handleEditorPrompts(edit, heading);
              await heading.waitFor({ timeout: 90000 });
              await edit
                .locator("#elementor-loading")
                .waitFor({ state: "hidden", timeout: 90000 });
              const widgetId = await heading.getAttribute("data-id");
              await edit.waitForFunction(
                (id) => !!window.elementor?.getContainer?.(id)?.view,
                widgetId,
              );
              await edit.evaluate((id) => {
                const { model, view } = elementor.getContainer(id);
                return $e.run("panel/editor/open", { model, view });
              }, widgetId);
              const title = edit
                .locator(".elementor-control-title textarea")
                .first();
              await title.waitFor();
              mark("firstEditableControls");
              const original = await title.inputValue();
              await title.fill("Benchmark editable heading");
              await canvas
                .getByRole("heading", {
                  name: "Benchmark editable heading",
                  exact: true,
                })
                .first()
                .waitFor();
              if (manualSelection) {
                await edit.evaluate(() => $e.run("document/save/draft"));
                await edit.reload({ waitUntil: "domcontentloaded" });
                await canvas
                  .getByRole("heading", {
                    name: "Benchmark editable heading",
                    exact: true,
                  })
                  .first()
                  .waitFor();
                assert.equal(
                  (await rpc("speed_progress", { job: id })).saved,
                  1,
                );
                output.earlyEditedId = progress.first.id;
              } else await title.fill(original);
              output.nativeEditVerified = true;
            } finally {
              if (manualSelection)
                await page.evaluate(() => window.lseSpeedReleaseConversion?.());
              await edit.close();
            }
          })().catch((e) => {
            output.errors.push("editor: " + e.message);
          });
        }
        if (progress.saved === expectedPages) mark("allDraftsSaved");
        if (progress.state === "ready" && !ui.busy && !selected) {
          selected = await context.newPage();
          await selected.goto(admin);
          await selected
            .locator('[data-import-id="' + id + '"]')
            .first()
            .click();
        }
        if (
          selected &&
          (await selected.locator("#lse-final-report").isVisible())
        ) {
          mark("finalReportVisible");
          const report = await selected.evaluate(() => LSEAdmin.importReport());
          await writeFile(
            destination.replace(/\.json$/, "-report.txt"),
            report,
          );
          break;
        }
      }
      await sleep(650);
    }
    assert(
      "finalReportVisible" in output.milestonesMs,
      "Timed out waiting for final report.",
    );
    await editorCheck;
    const job = await rpc("status", { job: id });
    assert.equal(job.state, "ready");
    assert.equal(
      job.pages.filter((entry) => entry.done && entry.post_status === "draft")
        .length,
      expectedPages,
    );
    assert.equal(job.media?.pending || 0, 0);
    if (manualSelection) {
      const first = job.pages.find((p) => p.id === output.earlyEditedId);
      assert.equal(first?.source_url, input.source);
      const retained = await rpc("test", { id: first.id });
      assert(
        JSON.stringify(retained.elements).includes(
          "Benchmark editable heading",
        ),
      );
      output.selectedConversions = await page.evaluate(
        () => lseSpeedConvertedURLs,
      );
      assert.equal(output.selectedConversions.length, 2);
      assert.deepEqual(
        output.selectedConversions,
        job.pages.map((p) => p.source_url),
      );
      output.earlyEditSurvived = true;
    }
    output.captureCheckpoints = await page.evaluate(
      (start) =>
        window.lseSpeedCaptureEvents.map(({ at, ...checkpoint }) => ({
          ms: Math.round(at - start),
          ...checkpoint,
        })),
      captureClock,
    );
    output.requests = await page.evaluate(() => window.lseSpeedRequests);
    output.files = job.assets.length;
    output.reusedMedia = job.assets.filter((item) => item.reused).length;
    output.jobTiming = job.timing;
    output.attachmentIds = job.assets.map((item) => item.id);
    await save();
    await verifySavedPreviews({
      browser,
      context,
      input,
      job,
      rpc,
      output,
      destination,
    });
    assert(output.nativeEditVerified);
    assert(!output.errors.length, output.errors.join("\n"));
  }
} catch (error) {
  output.errors.push(error.message);
  process.exitCode = 1;
  console.error(error.message);
} finally {
  cronActive = false;
  await scheduler;
  await save();
  if (httpReplay)
    await exec("podman", [
      "exec",
      container,
      "rm",
      "-f",
      "/tmp/lse-speed-http/index.json",
    ]);
  await browser.close();
}
