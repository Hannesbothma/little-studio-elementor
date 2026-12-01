import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const origin = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const screen = origin + "/wp-admin/admin.php?page=little-studio-elementor";
let capture = randomUUID().replaceAll("-", "");
const source = "https://93.184.216.34/" + capture + "/";
const encode = (value) => Buffer.from(value).toString("base64");
const pageRecord = (url, title, html) => ({
  url,
  requested: url,
  type: "text/html",
  kind: "page",
  data: encode(
    "<title>" +
      title +
      "</title><main><h1>" +
      title +
      "</h1>" +
      html +
      "</main>",
  ),
});
const image = {
  url: source + "photo.png",
  requested: source + "photo.png",
  kind: "asset",
  type: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=",
};
const seed = pageRecord(
  source,
  "Seed room",
  '<nav><a href="rooms/#features">Rooms</a></nav><img src="photo.png" alt="Seed image">',
);
const tail = pageRecord(
  source + "rooms/",
  "More rooms",
  '<a href="../">Guest house</a>',
);
const started = Date.now();
const batches = [
  { seq: 1, records: [seed] },
  {
    seq: 2,
    records: [image],
    seed_ready: true,
    warnings: [],
    failed_resources: [],
    timing: { started_ms: started },
  },
  {
    seq: 3,
    records: [
      tail,
      {
        ...tail,
        url: tail.url + "?view=all",
        requested: tail.url + "?view=all",
      },
    ],
  },
  {
    seq: 4,
    records: [],
    done: true,
    warnings: [],
    failed_resources: [],
    timing: {
      started_ms: started,
      finished_ms: started + 1000,
      bytes: 1234,
      resources: 4,
      retries: 0,
      active_ms: 100,
      fetch_ms: 50,
    },
  },
];
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    storageState: process.env.LSE_TEST_STORAGE_STATE,
  });
  let allowTail = false,
    finish = false,
    singlePage = false,
    droppedPrepare = false,
    droppedAppend = false;
  const deliveries = [];
  let singleBeforePrepare = null;
  let observedRequests = 0;
  context.on("request", (request) => {
    if (request.method() !== "POST") return;
    const body = request.postData() || "";
    if (
      /name="action"\r?\n\r?\nlse_(?:asset|assets|asset_lookup|page|stage_page)\r?\n/.test(
        body,
      )
    )
      observedRequests++;
  });
  await context.route("**/admin-ajax.php", async (route) => {
    const body = route.request().postData() || "";
    const action = body.match(/name="action"\r?\n\r?\n([^\r\n]+)/)?.[1];
    const payload = JSON.parse(
      body.match(/name="payload"\r?\n\r?\n([^\r\n]+)/)?.[1] || "{}",
    );
    const reply = (data) => route.fulfill({ json: { success: true, data } });
    if (singlePage && action === "lse_prepare")
      singleBeforePrepare = payload.timing.elapsed_before_prepare_ms;
    if (action === "lse_capture_start") {
      assert.equal(payload.early_page, true);
      return reply({ capture, source, background: true, seq: 0 });
    }
    if (
      action === "lse_capture_restart_worker" ||
      action === "lse_capture_cancel"
    )
      return reply({});
    if (action === "lse_capture_active")
      return reply({ capture, url: source, early_page: true });
    if (action === "lse_capture_delivery") {
      deliveries.push(payload.seq);
      if (singlePage) {
        await new Promise((resolve) => setTimeout(resolve, 650));
        return reply({
          from: 0,
          seq: 2,
          records: [seed, image],
          done: true,
          warnings: [],
          failed_resources: [],
          message: "Capture complete",
        });
      }
      if ((payload.seq === 2 && !allowTail) || (payload.seq === 3 && !finish))
        return reply({
          waiting: true,
          message: "Waiting for more captured pages.",
        });
      assert(batches[payload.seq]);
      return reply({
        from: payload.seq,
        done: false,
        message: "Capture progress",
        ...batches[payload.seq],
      });
    }
    if (
      (action === "lse_stream_prepare" && !droppedPrepare) ||
      (action === "lse_stream_append" && !droppedAppend)
    ) {
      let committed;
      try {
        committed = await route.fetch();
      } catch {
        return;
      } // Closing the prior tab can dispose its in-flight route.
      assert.equal((await committed.json()).success, true);
      if (action === "lse_stream_prepare") droppedPrepare = true;
      else droppedAppend = true;
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  let tab = await context.newPage();
  await tab.goto(screen);
  await tab.locator("[data-export-open]").first().click();
  await tab.locator("#lse-capture-url").fill(source);
  await tab.locator("#lse-capture-import").click();
  const early = tab.locator("#lse-capture-dialog[open] [data-lse-early-draft]");
  await early.waitFor({ timeout: 60000 });
  const job = await tab.evaluate(() => LSECapture.streamJob);
  const status = () =>
    tab.evaluate((id) => LSEAdmin.request("status", { job: id }), job);
  let saved = await status();
  assert.equal(saved.stream.sealed, false);
  assert.equal(saved.pages.length, 1);
  assert.equal(saved.pages[0].done, true);
  const seedId = saved.pages[0].id;
  assert.equal(
    Number(new URL(await early.getAttribute("href")).searchParams.get("post")),
    seedId,
  );
  await tab.evaluate(
    (id) => LSEAdmin.request("test", { operation: "edit", id }),
    seedId,
  );
  await tab.close();
  allowTail = true;
  tab = await context.newPage();
  await tab.goto(screen);
  await tab.locator('[data-import-id="' + job + '"]').click();
  await tab.locator("#lse-resume-import").click();
  async function waitForState(check) {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      const value = await status();
      if (check(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    throw Error(
      "Stream did not advance: " +
        (await tab.locator("#lse-capture-status").innerText()) +
        " · " +
        (await tab.locator("#lse-current").textContent()),
    );
  }
  saved = await waitForState((value) => value.pages.length === 2);
  assert.equal(saved.stream.sealed, false);
  assert.equal(saved.pages[1].source_url, tail.url);
  assert.equal(saved.pages[1].done, false);
  finish = true;
  await waitForState((value) => value.stream.sealed);
  for (let i = 0; i < 20; i++) {
    if ((await status()).state === "ready") break;
    await tab.evaluate(
      (queue) =>
        LSEAdmin.request("test", {
          operation: "background-cron",
          kind: "import",
          queue,
        }),
      job,
    );
  }
  saved = await status();
  assert.equal(saved.state, "ready");
  assert.deepEqual(saved.timing.capture, batches.at(-1).timing);
  assert(Number.isInteger(saved.timing.packaging_ms));
  assert.equal(
    saved.timing.requests,
    observedRequests,
    "Seed and tail browser requests must survive closing the tab",
  );
  assert.equal(saved.pages.length, 2);
  assert(saved.pages.every((page) => page.done));
  assert.equal(saved.pages[0].id, seedId);
  assert.deepEqual(saved.pages[1].source_aliases, [tail.url + "?view=all"]);
  const edited = await tab.evaluate(
    (id) => LSEAdmin.request("test", { id }),
    seedId,
  );
  assert.match(JSON.stringify(edited.elements), /Native Elementor edit/);
  assert(
    JSON.stringify(edited.elements).includes(saved.pages[1].url + "#features"),
    "The seed's native link did not follow the final inventory",
  );
  assert(droppedPrepare && droppedAppend);
  assert.equal(deliveries.filter((seq) => seq === 0).length, 1);
  const packed = await tab.evaluate(async () => {
    const address = "https://reuse.example/";
    const record = (path, type, raw, requested = path) => ({
      url: new URL(path, address).href,
      requested: new URL(requested, address).href,
      type,
      kind: type === "text/html" ? "page" : "asset",
      data: btoa(raw),
    });
    const page = (path, media) =>
      record(
        path,
        "text/html",
        '<title>Shared CSS</title><link rel="stylesheet" href="theme.css" media="' +
          media +
          '"><main>Page</main>',
      );
    const root = record(
      "/css/style.css",
      "text/css",
      '/* shared root */ @import "nested.css" layer(test);',
      "/theme.css",
    );
    const nested = record(
      "/css/nested.css",
      "text/css",
      "article{color:red;background:url(cover.png)}",
    );
    const seed = [
      page("/", "screen"),
      root,
      nested,
      record("/css/cover.png", "image/png", "pixels"),
    ];
    const tail = page("/other", "print");
    const cache = LSECapture.packageCache();
    const replace = LSEConverter.replaceCSSReferences;
    let calls = 0;
    LSEConverter.replaceCSSReferences = (css, work) => {
      if (css.startsWith("/* shared root */")) calls++;
      return replace(css, work);
    };
    try {
      const first = await LSECapture.packageWebsite(
        address,
        seed,
        [],
        undefined,
        [],
        cache,
      );
      const complete = await LSECapture.packageWebsite(
        address,
        structuredClone([...seed, tail]),
        [],
        undefined,
        [],
        cache,
      );
      const sharedCalls = calls;
      const cold = await LSECapture.packageWebsite(address, [...seed, tail]);
      const changed = [...seed, tail].map((r) =>
        r === nested
          ? record(
              "/css/nested.css",
              "text/css",
              "article{color:blue;background:url(cover.png)}",
            )
          : r,
      );
      const refreshed = await LSECapture.packageWebsite(
        address,
        changed,
        [],
        undefined,
        [],
        cache,
      );
      return {
        sharedCalls,
        first: first.pages[0].css,
        completeCSS: complete.pages.map((p) => p.css),
        coldEqual: JSON.stringify(cold) === JSON.stringify(complete),
        updated: refreshed.pages[0].css,
        assets: complete.assets.map((a) => a.url),
      };
    } finally {
      LSEConverter.replaceCSSReferences = replace;
    }
  });
  assert.equal(packed.sharedCalls, 1);
  assert.equal(packed.coldEqual, true);
  assert.deepEqual(packed.completeCSS, [
    packed.first,
    packed.first.replace("@media screen", "@media print"),
  ]);
  assert.equal(packed.assets.length, 1);
  assert.match(packed.updated, /color:blue/);
  // Cancelling a live stream keeps the first editable draft and stops its queue.
  capture = randomUUID().replaceAll("-", "");
  allowTail = false;
  finish = false;
  await tab.goto(screen);
  await tab.locator("[data-export-open]").first().click();
  await tab.locator("#lse-capture-url").fill(source);
  await tab.locator("#lse-capture-import").click();
  await tab
    .locator("#lse-capture-dialog[open] [data-lse-early-draft]")
    .waitFor({ timeout: 60000 });
  const cancelledId = await tab.evaluate(() => LSECapture.streamJob);
  assert.notEqual(cancelledId, job);
  await tab.locator("#lse-capture-close").click();
  await tab.waitForFunction(() => !LSECapture.busy, null, { timeout: 30000 });
  const stopped = await tab.evaluate(
    (job) => LSEAdmin.request("status", { job }),
    cancelledId,
  );
  assert.equal(stopped.stream.cancelled, true);
  assert.equal(stopped.pages.length, 1);
  assert.equal(stopped.pages[0].done, true);
  // Single-page sites have no partial marker and finish via the normal path.
  capture = randomUUID().replaceAll("-", "");
  singlePage = true;
  await tab.goto(screen);
  await tab.locator("[data-export-open]").first().click();
  await tab.locator("#lse-capture-url").fill(source);
  await tab.locator("#lse-capture-import").click();
  await tab.waitForFunction(
    () =>
      !LSEAdmin.busy && !LSECapture.busy && !!LSEAdmin.job?.background?.phase,
    null,
    { timeout: 60000 },
  );
  const single = await tab.evaluate(() => LSEAdmin.job);
  assert.equal(single.stream, undefined);
  assert.equal(single.pages.length, 1);
  assert.equal(single.pages[0].done, true);
  assert(
    singleBeforePrepare >= 650,
    "Missing server timings lost the wait since clicking Import",
  );
  console.log(
    "Early seed, metadata-only append, delayed tail, lost replies, tab-close resume, query alias and Elementor edit preservation passed.",
  );
} finally {
  await browser.close();
}
