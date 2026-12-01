import assert from "node:assert/strict";
import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";
const guards = process.argv.includes("--guards");
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.goto(
    (process.env.LSE_TEST_URL || "http://127.0.0.1:9555") +
      "/wp-admin/admin.php?page=little-studio-elementor",
    { waitUntil: "domcontentloaded", timeout: 90000 },
  );
  await tab.waitForFunction(() => window.LSEAdmin);
  const { id, ajax, nonce } = await tab.evaluate(
    async (count) => {
      LSEAdmin.setJob(null);
      const fingerprint = crypto.randomUUID().replaceAll("-", "").repeat(2);
      const job = await LSEAdmin.request("prepare", {
        fingerprint,
        site_id: "closed-" + fingerprint.slice(0, 16),
        title: "Closed-tab images",
        pages: [{ key: "home", title: "Photos" }],
        site: { home_key: "home", navigation: [] },
        layout: "elementor_canvas",
      });
      const canvas = document.createElement("canvas");
      canvas.width = 720;
      canvas.height = 520;
      const ctx = canvas.getContext("2d");
      const files = [],
        assets = [];
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = ["#24b", "#4c2", "#a45", "#366", "#b22"][i];
        ctx.fillRect(0, 0, 720, 520);
        const b = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.9),
        );
        files.push(
          new File([b, fingerprint], i + ".jpg", { type: "image/jpeg" }),
        );
        assets.push({ url: "https://photos.example/" + i + ".jpg" });
      }
      const saved = await LSEAdmin.request(
        "assets",
        { job: job.id, assets },
        files,
      );
      for (let i = saved.assets.length; i < files.length; i++)
        await LSEAdmin.request(
          "asset",
          { job: job.id, ...assets[i] },
          files[i],
        );
      await LSEAdmin.request("page", {
        job: job.id,
        key: "home",
        compact: true,
        elements: [
          {
            id: "abcdffff",
            elType: "widget",
            widgetType: "heading",
            settings: { title: "Photos" },
            elements: [],
          },
        ],
      });
      let ready;
      do {
        ready = await LSEAdmin.request("finish", {
          job: job.id,
          compact: true,
        });
      } while (ready.state === "finishing");
      if (ready.media.pending !== count)
        throw Error(
          "Unexpected number of deferred images: " + ready.media.pending,
        );
      return { id: job.id, ajax: LSE_CONFIG.ajax, nonce: LSE_CONFIG.nonce };
    },
    guards ? 5 : 3,
  );
  await tab.close();
  const rpc = async (action, payload = {}) => {
    const r = await context.request.post(ajax, {
      form: {
        action: "lse_" + action,
        nonce,
        payload: JSON.stringify(payload),
      },
    });
    const result = await r.json();
    assert.equal(result.success, true, JSON.stringify(result));
    return result.data;
  };
  const due = () => rpc("test", { operation: "stream-media-due" });
  if (guards) {
    await due();
    const contention = await rpc("test", {
      operation: "stream-media-tick",
      contended: true,
    });
    assert.deepEqual([contention.before, contention.after], [5, 5]);
    assert.ok(contention.next_delay >= 55);
    await rpc("test", { operation: "image-failure", enabled: true });
    try {
      await due();
      const stalled = await rpc("test", { operation: "stream-media-tick" });
      assert.deepEqual([stalled.before, stalled.after], [5, 5]);
      assert.ok(stalled.next_delay >= 55);
    } finally {
      await rpc("test", { operation: "image-failure", enabled: false });
    }
    const failed = (await rpc("status", { job: id })).media.errors[0];
    assert.ok(failed?.skip?.token);
    await due();
    const progressed = await rpc("test", { operation: "stream-media-tick" });
    assert.ok(progressed.after >= 2 && progressed.after < 5);
    assert.ok(progressed.next_delay <= 1);
    const task = await rpc("test", { operation: "image-state", id: failed.id });
    assert.equal(task.task.attempts, 1);
    assert.equal(task.task.error.length > 0, true);
    await rpc("media_process", { job: id, attachment: failed.id, retry: true });
  }
  // Anchor the first worker wake-up identically across before/after builds.
  await due();
  const start = performance.now(),
    ticks = [];
  while (performance.now() - start < 180000) {
    const tick = await rpc("test", { operation: "stream-media-tick" });
    if (tick.ran)
      ticks.push({ ...tick, elapsedMs: Math.round(performance.now() - start) });
    if (!tick.after) break;
    assert.ok(tick.next_delay !== null);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(5, Math.max(0.1, tick.next_delay)) * 1000),
    );
  }
  const ready = await rpc("status", { job: id });
  assert.equal(ready.media.pending, 0);
  assert.equal(ready.media.errors.length, 0);
  const result = {
    elapsedMs: Math.round(performance.now() - start),
    ticks,
    job: id,
    sizes: [],
    renditions: [],
  };
  for (const asset of ready.assets) {
    const state = await rpc("test", { operation: "image-state", id: asset.id });
    for (const key of Object.keys(state.task.sizes))
      assert.ok(state.meta.sizes[key]);
    result.sizes.push(Object.keys(state.task.sizes));
    result.renditions.push(
      await rpc("test", { operation: "stream-media-digests", id: asset.id }),
    );
  }
  if (process.argv[2] && process.argv[2] !== "--guards")
    await writeFile(process.argv[2], JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
