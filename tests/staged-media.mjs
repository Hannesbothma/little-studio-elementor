import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const browser = await chromium.launch();
async function check(background) {
  const nonce = randomUUID();
  const source = "https://93.184.216.34/lse-capture/staged/" + nonce + "/";
  const tab = await browser.newPage();
  const uploaded = [];
  tab.on("response", (response) => {
    const data = response.request().postData() || "";
    if (/\r\n\r\nlse_assets?\r\n/.test(data) && data.includes("filename="))
      uploaded.push(data.length);
  });
  await tab.goto(base + "/wp-admin/admin.php?page=little-studio-elementor");
  await tab.locator("[data-export-open]").first().click();
  await tab.locator("#lse-capture-url").fill(source);
  const gotCapture = tab.waitForResponse((r) =>
    r.request().postData()?.includes("\r\n\r\nlse_capture_start\r\n"),
  );
  const staged = tab.waitForResponse(
    (r) => r.request().postData()?.includes("\r\n\r\nlse_captured_assets\r\n"),
    { timeout: 60000 },
  );
  await tab
    .locator(background ? "#lse-capture-import" : "#lse-capture-start")
    .click();
  const capture = (await (await gotCapture).json()).data.capture;
  if (background) {
    await tab.evaluate(
      (queue) =>
        LSEAdmin.request("test", {
          operation: "background-cron",
          kind: "scan",
          queue,
        }),
      capture,
    );
  } else {
    await tab.locator("#lse-review").waitFor();
    await tab.locator("#lse-import-background").click();
  }
  const response = await staged;
  const saved = (await response.json()).data;
  assert.equal(saved.assets?.length, 1, JSON.stringify(saved));
  assert.equal(saved.assets[0].reused, false);
  const media = await tab.request.get(saved.assets[0].url);
  assert.equal(media.status(), 200);
  const expected = createHash("sha256")
    .update(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=",
        "base64",
      ),
    )
    .update(nonce)
    .digest("hex");
  assert.equal(
    createHash("sha256")
      .update(await media.body())
      .digest("hex"),
    expected,
  );
  await tab.waitForFunction(
    () => !window.LSECapture.busy && !window.LSEAdmin.busy,
    null,
    { timeout: 90000 },
  );
  assert.deepEqual(uploaded, []);
  await tab.close();
  console.log(
    JSON.stringify({
      background,
      coldCapture: true,
      byteIdenticalImage: true,
      browserMediaUploads: 0,
    }),
  );
}
try {
  await check(true);
  await check(false);
} finally {
  await browser.close();
}
