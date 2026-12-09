import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";

const base = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  await tab.goto(base + "/wp-admin/admin.php?page=little-studio-elementor");
  await tab.waitForFunction(() => window.LSEAdmin);
  const call = (action, data) =>
    tab.evaluate(([a, d]) => LSEAdmin.request(a, d), [action, data]);
  const uuid = randomUUID();
  const job = await call("start", {
    fingerprint: createHash("sha256").update(uuid).digest("hex"),
    site_id: uuid,
    title: "SVG geometry",
    pages: [{ key: "home", title: "SVG geometry", slug: uuid }],
    site: { home_key: "home", navigation: [] },
  });
  const upload = (label, attributes, url = label) =>
    tab.evaluate(
      ([job, label, attributes, uuid, url]) => {
        const source =
          '<svg xmlns="http://www.w3.org/2000/svg" ' +
          attributes +
          "><title>" +
          uuid +
          '</title><rect width="27" height="12"/></svg>';
        return LSEAdmin.request(
          "asset",
          { job, url: "https://assets.example/" + uuid + "/" + url + ".svg" },
          new File(
            [source],
            "lse-svg-geometry-" + uuid + "-" + label + ".svg",
            { type: "image/svg+xml" },
          ),
        );
      },
      [job.id, label, attributes, uuid, url],
    );
  const dims = (id) => call("test", { operation: "svg-geometry", id });
  const sized = await upload("rectangle", 'width="27.5px" height="12"');
  const actual = await dims(sized.id);
  assert.deepEqual(actual.initial, [28, 12]);
  assert.equal(actual.lookups, 0);
  assert.deepEqual([actual.meta.width, actual.meta.height], [28, 12]);
  const duplicate = await upload(
    "rectangle",
    'width="27.5px" height="12"',
    "reused",
  );
  assert.equal(duplicate.id, sized.id);
  assert.equal(duplicate.reused, true);
  assert.deepEqual(await dims(duplicate.id), actual);

  const source = "https://93.184.216.34/lse-capture/svg-geometry/" + uuid + "/";
  const capture = await call("capture_start", { url: source });
  let seq = 0;
  let staged;
  for (let i = 0; i < 8 && !staged; i++) {
    const result = await call("capture_batch", {
      capture: capture.capture,
      seq,
      stage_media: true,
    });
    const index = result.records.findIndex(
      (record) => record.type === "image/svg+xml",
    );
    if (index >= 0) {
      const bytes = Buffer.from(result.records[index].data, "base64");
      const url =
        "https://little-studio-assets.invalid/capture/" +
        createHash("sha256").update(bytes).digest("hex") +
        ".svg";
      const response = await call("captured_assets", {
        job: job.id,
        capture: capture.capture,
        from: result.from,
        assets: [
          { index, url, name: "lse-svg-geometry-" + uuid + "-viewbox.svg" },
        ],
      });
      assert.equal(response.assets.length, 1);
      staged = response.assets[0];
    }
    seq = result.seq;
    if (result.done) break;
  }
  assert.ok(staged);
  assert.equal(staged.reused, false);
  const fromCapture = await dims(staged.id);
  assert.deepEqual(fromCapture.initial, [96, 44]);
  assert.deepEqual([fromCapture.meta.width, fromCapture.meta.height], [96, 44]);
  assert.equal(fromCapture.lookups, 0);
  const dimensionless = await upload("no-size", "");
  const originalHandling = await dims(dimensionless.id);
  assert.deepEqual(originalHandling.initial, [null, null]);
  assert.ok(!originalHandling.meta?.width && !originalHandling.meta?.height);
  console.log(
    JSON.stringify({
      upload: actual.initial,
      capturedSideload: fromCapture.initial,
      lookupsWithDimensions: actual.lookups + fromCapture.lookups,
      dimensionless: originalHandling.initial,
      reuse: true,
    }),
  );
} finally {
  await browser.close();
}
