import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
    storageState: process.env.LSE_TEST_STORAGE_STATE,
  });
  const tab = await context.newPage();
  const site = "https://example.test";
  const records = [
    [
      "/",
      "Stay here",
      '<nav><a href="/suite/">Suite</a><a href="/suite/view/">View</a></nav>',
    ],
    ["/suite/", "Unconvertible Suite", ""],
    ["/suite/view/", "Suite view", ""],
    ["/omitted/", "Omitted page", ""],
  ].map(([path, title, nav]) => ({
    url: site + path,
    requested: site + path,
    kind: "page",
    type: "text/html",
    data: Buffer.from(
      "<title>" +
        title +
        "</title>" +
        nav +
        "<main><h1>" +
        title +
        "</h1>" +
        (path === "/"
          ? '<img src="/seed.png">'
          : path === "/suite/view/"
            ? '<img src="/tail.png">'
            : path === "/omitted/"
              ? '<img src="/omitted.png">'
              : "") +
        "</main>",
    ).toString("base64"),
  }));
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=",
    "base64",
  );
  for (const name of ["seed", "tail", "omitted"]) {
    records.push({
      url: site + "/" + name + ".png",
      requested: site + "/" + name + ".png",
      kind: "asset",
      type: "image/png",
      data: Buffer.concat([png, Buffer.from(name)]).toString("base64"),
    });
  }
  const mediaChecks = [];
  await tab.route("**/admin-ajax.php", async (route) => {
    const body = route.request().postDataBuffer()?.toString() || "";
    const action = body.match(/name="action"\r?\n\r?\n([^\r\n]+)/)?.[1];
    if (action === "lse_asset_lookup") {
      const payload = body.match(/name="payload"\r?\n\r?\n([^\r\n]+)/)?.[1];
      mediaChecks.push(JSON.parse(payload).assets.map((asset) => asset.name));
    }
    if (action === "lse_capture_start")
      return route.fulfill({
        json: { success: true, data: { capture: "test-capture" } },
      });
    if (action === "lse_capture_cancel")
      return route.fulfill({ json: { success: true, data: {} } });
    if (action === "lse_capture_batch")
      return route.fulfill({
        json: {
          success: true,
          data: {
            done: true,
            seq: 1,
            records,
            failed_resources: [
              {
                url: site + "/closed/",
                kind: "page",
                status: 404,
                error: "HTTP 404",
              },
            ],
          },
        },
      });
    await route.continue();
  });
  await tab.goto(origin + "/wp-admin/admin.php?page=little-studio-elementor", {
    waitUntil: "domcontentloaded",
  });
  await tab.waitForFunction(() => window.LSECapture && !window.LSEManage?.busy);
  await tab
    .getByRole("heading", { name: "Bring your website into Elementor" })
    .waitFor();
  await tab.evaluate(() => {
    const original = LSEConverter.convert;
    window.convertedURLs = [];
    LSEConverter.convert = async (project, page, options) => {
      window.convertedURLs.push(page.url);
      if (page.url.endsWith("/suite/")) {
        await new Promise((resolve) => {
          window.releaseTail = resolve;
        });
        throw Error("Fixture conversion failed.");
      }
      return original(project, page, options);
    };
  });
  let downloaded = false;
  tab.on("download", () => {
    downloaded = true;
  });
  await tab.locator("[data-export-open]").first().click();
  await tab.locator("#lse-capture-url").fill(site + "/");
  await tab.locator("#lse-capture-start").click();
  await tab.locator("#lse-flow-dialog[open] #lse-import").waitFor();
  assert.equal(downloaded, false);
  assert.deepEqual(await tab.evaluate(() => window.convertedURLs), []);
  await tab.getByRole("checkbox", { name: "Import Omitted page" }).uncheck();
  assert(await tab.locator("#lse-final-report").isHidden());
  // The first save must happen before the remaining pages are staged for background work.
  await tab.locator("#lse-import-background").click();
  await tab.waitForFunction(() => typeof window.releaseTail === "function");
  const early = tab.locator("#lse-progress [data-lse-early-draft]");
  assert(await early.isVisible());
  const seedId = Number(
    new URL(await early.getAttribute("href")).searchParams.get("post"),
  );
  const checkpoint = await tab.evaluate(() =>
    LSEAdmin.request("status", { job: LSEAdmin.job.id }),
  );
  assert.deepEqual(
    checkpoint.pages.filter((p) => p.done).map((p) => p.id),
    [seedId],
  );
  assert.deepEqual(checkpoint.staged_pages || [], []);
  assert.deepEqual(mediaChecks, [["seed.png"], ["tail.png"]]);
  const savedSeed = await tab.evaluate(
    (id) => LSEAdmin.request("test", { id }),
    seedId,
  );
  assert.match(JSON.stringify(savedSeed.elements), /Stay here/);
  await tab.evaluate(
    (id) => LSEAdmin.request("test", { operation: "edit", id }),
    seedId,
  );
  await tab.evaluate(() => window.releaseTail());
  await tab.locator("#lse-skip-item").waitFor();
  assert.match(
    await tab.locator("#lse-error-item").textContent(),
    /Fixture conversion failed/,
  );
  await tab.locator("#lse-skip-item").click();
  await tab.waitForFunction(
    () => !LSEAdmin.busy && Boolean(LSEAdmin.job?.background?.phase),
  );
  const id = await tab.evaluate(() => LSEAdmin.job.id);
  for (let n = 0; n < 12; n++) {
    if (
      (await tab.evaluate((job) => LSEAdmin.request("status", { job }), id))
        .state === "ready"
    )
      break;
    await tab.evaluate(
      (queue) =>
        LSEAdmin.request("test", {
          operation: "background-cron",
          kind: "import",
          queue,
        }),
      id,
    );
  }
  assert.deepEqual(
    (await tab.evaluate(() => window.convertedURLs)).map(
      (url) => new URL(url).pathname,
    ),
    ["/", "/suite/", "/suite/view/"],
  );
  await tab.reload();
  await tab.locator('[data-import-id="' + id + '"]').click();
  await tab.waitForFunction(() => LSEAdmin.job?.state === "ready");
  const saved = await tab.evaluate(
    (job) => LSEAdmin.request("status", { job }),
    id,
  );
  assert.equal(saved.pages.filter((p) => p.done).length, 2);
  assert.equal(saved.pages.filter((p) => p.skipped).length, 1);
  const edited = await tab.evaluate(
    (id) => LSEAdmin.request("test", { id }),
    seedId,
  );
  assert.match(JSON.stringify(edited.elements), /Native Elementor edit/);
  const copyReport = tab.locator("main [data-lse-copy-report]");
  await copyReport.click();
  await copyReport.filter({ hasText: /^Copied$/ }).waitFor();
  const report = await tab.evaluate(() => navigator.clipboard.readText());
  assert.match(report, /Skipped page · Unconvertible Suite/);
  assert.match(
    report,
    /Skipped unavailable source page · https:\/\/example\.test\/closed\/ · page · HTTP 404/,
  );
  const unfinished = await tab.evaluate(() =>
    LSEAdmin.request("start", {
      fingerprint: crypto.randomUUID().replaceAll("-", "").repeat(2),
      site_id: "refresh-test",
      title: "Saved unfinished import",
      pages: [
        { key: "home", title: "Unfinished draft", slug: "unfinished-draft" },
      ],
      site: { home_key: "home", navigation: [] },
      layout: "elementor_canvas",
    }),
  );
  const checkedSavedImport = tab.waitForResponse((res) =>
    res.request().postData()?.includes("\r\n\r\nlse_status\r\n"),
  );
  await tab.reload();
  await checkedSavedImport;
  const savedImport = tab.locator('[data-import-id="' + unfinished.id + '"]');
  await savedImport.waitFor();
  assert.equal(
    await tab.locator("#lse-flow-dialog").evaluate((d) => d.open),
    false,
  );
  await savedImport.click();
  await tab
    .getByRole("heading", { name: "Saved unfinished import", exact: true })
    .waitFor();
  assert.equal(
    await tab.locator("#lse-flow-dialog").evaluate((d) => d.open),
    false,
  );
  console.log(
    "Verified URL conversion skip, source 404 reporting, saved drafts and no reminder on refresh.",
  );
} finally {
  await browser.close();
}
