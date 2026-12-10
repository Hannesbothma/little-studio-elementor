import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";

const screen =
  (process.env.LSE_TEST_URL || "http://127.0.0.1:9416") +
  "/wp-admin/admin.php?page=little-studio-elementor";
const source = "https://93.184.216.34/lse-capture/background/";
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    storageState: process.env.LSE_TEST_STORAGE_STATE,
  });
  const [first, second] = await Promise.all([
    context.newPage(),
    context.newPage(),
  ]);
  // Playground signs in a new browser context on its first visit. Both tabs
  // must use that same session when WordPress issues their AJAX nonces.
  await first.goto(screen, { waitUntil: "domcontentloaded", timeout: 90000 });
  await second.goto(screen, { waitUntil: "domcontentloaded", timeout: 90000 });
  const { user, version } = await first.evaluate(() => ({
    user: LSE_CONFIG.userId,
    version: LSE_CONFIG.conversionVersion,
  }));
  const rpc = (tab, action, payload) =>
    tab.evaluate(
      ([action, payload]) => LSEAdmin.request(action, payload),
      [action, payload],
    );
  const capture = (tab, url) =>
    rpc(tab, "capture_start", { url, early_page: true, background: true });
  const meta = (capture, url) => ({
    converter_version: version,
    capture_id: capture,
    site_id: "site-" + capture,
    title: "Capture race",
    layout: "elementor_canvas",
    pages: [{ key: "home", title: "Draft", url, slug: "draft" }],
    site: { home_key: "home", navigation: [] },
    capture: { source: url, complete: false },
  });
  const old = await capture(first, source);
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  let reached;
  const paused = new Promise((resolve) => {
    reached = resolve;
  });
  await first.route("**/admin-ajax.php", async (route) => {
    if (route.request().postData()?.includes("\r\nlse_stream_prepare\r\n")) {
      reached();
      await hold;
    }
    await route.continue();
  });
  const delayed = rpc(first, "stream_prepare", meta(old.capture, source));
  const rejected = assert.rejects(delayed, /cancelled or replaced/i);
  await paused;
  const replaced = await capture(second, source);
  release();
  await rejected;
  const id = createHash("sha256")
    .update("lse-stream:" + user + ":" + old.capture)
    .digest("hex")
    .slice(0, 32);
  await assert.rejects(rpc(second, "status", { job: id }), /unavailable/);
  await first.unrouteAll();
  const saved = await rpc(
    second,
    "stream_prepare",
    meta(replaced.capture, source),
  );
  const draft = await rpc(second, "page", {
    job: saved.id,
    key: "home",
    compact: true,
    css: "",
    elements: [
      {
        id: "abcd1234",
        elType: "widget",
        widgetType: "heading",
        settings: { title: "Kept seed" },
        elements: [],
      },
    ],
  });
  assert(draft.saved);
  const stale = await rpc(first, "status", { job: saved.id });
  const different = await capture(second, source + "?latest=1");
  const keep = await rpc(second, "status", { job: saved.id });
  assert(keep.stream.cancelled);
  assert(keep.pages[0].done);
  assert.equal(keep.pages[0].id, saved.pages[0].id);
  const data = await second.evaluate(
    async ({ id, url }) => {
      const key = "lse-scan:" + LSE_CONFIG.ajax + ":" + LSE_CONFIG.userId;
      const value = {
        capture: id,
        seq: 42,
        count: 1,
        last: 0,
        background: true,
        importAfterScan: true,
        url,
        expires: Date.now() + 3600000,
      };
      localStorage.setItem(key, JSON.stringify(value));
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(key, 1);
        req.onupgradeneeded = () =>
          req.result
            .createObjectStore("batches")
            .createIndex("storedAt", "storedAt");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise((resolve, reject) => {
        const t = db.transaction("batches", "readwrite");
        t.objectStore("batches").put(
          { storedAt: Date.now(), records: [], seq: 42 },
          [id, 0],
        );
        t.oncomplete = resolve;
        t.onabort = () => reject(t.error);
      });
      db.close();
      return { key, value };
    },
    { id: different.capture, url: source + "?latest=1" },
  );
  let restarts = 0;
  first.on("request", (request) => {
    if (request.postData()?.includes("\r\nlse_capture_restart_worker\r\n"))
      restarts++;
  });
  // A stale status response can still report the old import as open.
  await first.route("**/admin-ajax.php", (route) =>
    route.request().postData()?.includes("\r\nlse_status\r\n")
      ? route.fulfill({ json: { success: true, data: stale } })
      : route.continue(),
  );
  await assert.rejects(
    first.evaluate((job) => LSECapture.resumeStream(job), stale),
    /no longer active/,
  );
  await first.unrouteAll();
  await first.evaluate((job) => LSECapture.resumeStream(job), stale);
  assert.equal(restarts, 0);
  const fields = await second.evaluate(async ({ key, value }) => {
    const db = await new Promise((resolve) => {
      const req = indexedDB.open(key, 1);
      req.onsuccess = () => resolve(req.result);
    });
    const seq = await new Promise((resolve) => {
      const request = db
        .transaction("batches")
        .objectStore("batches")
        .get([value.capture, 0]);
      request.onsuccess = () => resolve(request.result?.seq);
    });
    db.close();
    return { state: JSON.parse(localStorage.getItem(key)), seq };
  }, data);
  assert.deepEqual(fields, { state: data.value, seq: 42 });
  assert.equal(
    (await rpc(second, "capture_active", {})).capture,
    different.capture,
  );
  await rpc(second, "capture_cancel", { capture: different.capture });
  for (const path of ["", "bulk/"]) {
    const scan = await capture(
      second,
      "https://93.184.216.34/lse-capture/" + path,
    );
    const deliver = (seq) =>
      rpc(second, "capture_delivery", { capture: scan.capture, seq });
    let seq = 0,
      done = false,
      seedMarkers = 0,
      resources = 0;
    for (let n = 0; !done && n < 50; n++) {
      assert(
        await rpc(second, "test", {
          operation: "background-cron",
          kind: "scan",
          queue: scan.capture,
        }),
      );
      let checkpoints = 0;
      while (!done) {
        const step = await deliver(seq);
        if (step.waiting) break;
        assert(
          ++checkpoints <= 2,
          "A capture worker exceeded its checkpoint limit",
        );
        assert(
          step.seq - seq <= 32,
          "A checkpoint exceeded its origin-request limit",
        );
        assert.deepEqual(
          await deliver(seq),
          step,
          "A lost delivery must replay the same batch",
        );
        resources += step.records.length;
        seq = step.seq;
        done = step.done;
        if (step.seed_ready) {
          seedMarkers++;
          assert(
            (await deliver(seq)).waiting,
            "The worker kept fetching after the editable-seed boundary",
          );
          break;
        }
      }
    }
    assert(done);
    if (path) {
      assert.equal(resources, 149);
      assert.equal(seedMarkers, 0);
    } else assert.equal(seedMarkers, 1);
    await rpc(second, "capture_cancel", { capture: scan.capture });
  }
  console.log(
    "Verified delayed first prepare after replacement creates no job, saved seed survives cancellation, and stale resume preserves the new tab’s checkpoint and batches.",
  );
} finally {
  await browser.close();
}
