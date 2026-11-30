import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const origin = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const browser = await chromium.launch({
  executablePath: process.env.LSE_CHROMIUM || undefined,
});
try {
  const page = await browser.newPage();
  if (process.env.LSE_TEST_PASSWORD_FILE) {
    const password = (
      await readFile(process.env.LSE_TEST_PASSWORD_FILE, "utf8")
    ).trim();
    await page.goto(origin + "/wp-login.php");
    await page.locator("#user_login").fill(process.env.LSE_TEST_USER);
    await page.locator("#user_pass").fill(password);
    await Promise.all([
      page.waitForURL("**/wp-admin/**"),
      page.locator("#wp-submit").click(),
    ]);
  }
  await page.goto(origin + "/wp-admin/admin.php?page=little-studio-elementor");
  await page.waitForFunction(() => window.LSEManage && !LSEManage.busy);
  const rpc = (action, input) =>
    page.evaluate(
      ([action, input]) => LSEAdmin.request(action, input),
      [action, input],
    );
  const start = (title) => {
    const key = randomUUID();
    return rpc("start", {
      fingerprint: key.replaceAll("-", "").repeat(2),
      site_id: key,
      title,
      pages: [{ key: "home", title, slug: key }],
      site: { home_key: "home", navigation: [] },
      layout: "elementor_canvas",
    });
  };
  const first = await start("Queued removal");
  const other = await start("Keep this import");
  const unfinished = await start("Remove only this unfinished import");
  const seed = (job, label, id) =>
    rpc("test", {
      operation: "seed-cleanup-attachment",
      job: job.id,
      name: label + "-" + randomUUID() + ".svg",
      id,
    });
  const exclusive = await seed(first, "exclusive");
  const shared = await seed(first, "shared");
  await seed(other, "shared-reference", shared.id);
  const fileExists = (id) =>
    rpc("test", { operation: "attachment-exists", id });
  const endpoint = "**/wp-admin/admin-ajax.php";
  const interrupt = (route) =>
    route.request().postData()?.includes("lse_cleanup_import_files")
      ? route.abort()
      : route.continue();
  await page.route(endpoint, interrupt);
  await page.reload();
  const select = async (job) => {
    await page.waitForFunction(() => window.LSEManage && !LSEManage.busy);
    await page.locator('[data-import-id="' + job.id + '"]').click();
    await page.waitForFunction(
      (id) => LSEManage.current?.id === id && !LSEManage.busy,
      job.id,
    );
  };
  await select(first);
  await page.locator("#lse-import-menu > summary").click();
  await page.locator("#lse-delete-import").click();
  await page
    .locator('[data-import-id="' + first.id + '"]')
    .waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Retry file cleanup" }).waitFor();
  assert.equal(
    (await rpc("status", { job: first.id })).pages[0].post_status,
    "missing",
  );
  assert(await fileExists(exclusive.id));
  const savedQueue = (await rpc("imports", { offset: 0 })).cleanups.find(
    (item) => item.id === first.id,
  );
  assert.equal(savedQueue.checked, 0);
  assert.equal(savedQueue.total, 2);

  await page.unroute(endpoint, interrupt);
  let lostResponse = false;
  let checkedSavedProgress = false;
  await page.route(endpoint, async (route) => {
    const request = route.request().postData() || "";
    if (request.includes("lse_cleanup_import_progress")) {
      checkedSavedProgress = true;
    }
    if (!lostResponse && request.includes("lse_cleanup_import_files")) {
      const response = await route.fetch();
      assert(response.ok());
      lostResponse = true;
      await route.abort("timedout");
    } else {
      await route.continue();
    }
  });
  await page.reload();
  await page
    .locator("#lse-file-cleanup")
    .getByText(/Files deleted 1 · Files kept 1/)
    .waitFor();
  assert(
    lostResponse && checkedSavedProgress,
    "A lost cleanup response requires a fresh status check",
  );
  assert.equal(
    await page.getByRole("button", { name: "Retry file cleanup" }).count(),
    0,
  );
  assert(!(await fileExists(exclusive.id)));
  assert(await fileExists(shared.id));
  assert(
    !(await rpc("imports", { offset: 0 })).cleanups.some(
      (item) => item.id === first.id,
    ),
  );

  await select(other);
  await page.evaluate((job) => LSEManage.remove(job), unfinished);
  assert.equal(
    (await rpc("status", { job: unfinished.id })).pages[0].post_status,
    "trash",
  );
  assert.equal(
    (await rpc("status", { job: other.id })).pages[0].post_status,
    "draft",
  );
  console.log(
    "Verified immediate page removal, cleanup after reload, shared file retention, and selection of unfinished imports.",
  );
} finally {
  await browser.close();
}
