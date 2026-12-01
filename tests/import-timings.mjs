import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    storageState: process.env.LSE_STORAGE_STATE,
  });
  const page = await context.newPage();
  const root = process.env.LSE_TEST_URL || "http://127.0.0.1:9420";
  const admin = root + "/wp-admin/admin.php?page=little-studio-elementor";
  await page.goto(admin);
  await page.waitForFunction(() => window.LSEAdmin);
  const title = "Import timings " + randomUUID();
  const body =
    "<!doctype html><html><head><title>" +
    title +
    "</title></head><body><main><h1>Editable heading</h1><p>Timing check</p></main></body></html>";
  await page
    .locator("#lse-file")
    .setInputFiles({
      name: "timings.html",
      mimeType: "text/html",
      buffer: Buffer.from(body),
    });
  await page.waitForFunction(() => window.LSEAdmin.project && !LSEAdmin.busy);
  assert.equal(await page.locator("#lse-final-report").isVisible(), false);
  await page.evaluate(() => LSEAdmin.run());
  const job = await page.evaluate(() => LSEAdmin.job);
  assert.equal(job.state, "ready");
  assert.ok(job.pages.every((p) => p.done));
  for (const field of [
    "started_ms",
    "first_saved_ms",
    "last_saved_ms",
    "report_ready_ms",
  ]) {
    assert.ok(job.timing[field] > 0, field);
  }
  assert.ok(job.timing.started_ms <= job.timing.first_saved_ms);
  assert.ok(job.timing.first_saved_ms <= job.timing.last_saved_ms);
  assert.ok(job.timing.last_saved_ms <= job.timing.report_ready_ms);
  assert.ok(job.timing.conversion_ms > 0);
  assert.ok(job.timing.save_ms > 0);
  assert.ok(job.timing.request_ms > 0);
  assert.ok(job.timing.submitted_payload_bytes > 0);
  const report = await page.evaluate(() => LSEAdmin.importReport());
  for (const line of [
    "First editable draft",
    "All selected drafts saved",
    "Final report ready",
    "Responsive conversion",
  ]) {
    assert.ok(report.includes(line), line);
  }
  await page.reload();
  await page.waitForFunction(() => window.LSEAdmin);
  const reopened = await page.evaluate(
    (id) => LSEAdmin.request("status", { job: id }),
    job.id,
  );
  assert.deepEqual(reopened.timing, job.timing);
  console.log(
    JSON.stringify({
      version: await page.evaluate(() => LSE_CONFIG.version),
      timing: job.timing,
    }),
  );
} finally {
  await browser.close();
}
