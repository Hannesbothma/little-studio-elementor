import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium } from "playwright";

const reports = await readFile(
  new URL("../assets/reports.js", import.meta.url),
);
let ranPageScript = false;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=UTF-8");
  if (req.url === "/preview") {
    res.end(`<!doctype html><style>*{margin:0}@media (max-width:500px){main{width:470px}}</style>
      <main data-elementor-id="42">Room</main><script>fetch('/ran-page-script')</script>`);
  } else if (req.url === "/ran-page-script") {
    ranPageScript = true;
    res.end();
  } else {
    res.end("<!doctype html><body>Editor tools</body>");
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true });
try {
  const tab = await browser.newPage();
  const origin = "http://127.0.0.1:" + server.address().port;
  await tab.goto(origin);
  await tab.addScriptTag({ content: reports.toString() });
  const page = {
    done: true,
    id: 42,
    title: "Room",
    preview_url: origin + "/preview",
  };
  const check = (item) =>
    tab.evaluate((p) => LSEReports.previewEvidence({ pages: [p] }), item);
  const evidence = await check(page);
  assert.match(evidence, /1440px viewport · 0px horizontal overflow/);
  assert.match(evidence, /390px viewport · 80px horizontal overflow/);
  assert.equal(ranPageScript, false);
  assert.match(
    await check({ ...page, id: 50 }),
    /did not return the expected Elementor page/,
  );
  assert.equal(await tab.locator("iframe").count(), 0);
  assert.match(
    await check({ ...page, preview_url: "https://elsewhere.invalid/" }),
    /different origin/,
  );
  console.log(
    "Verified saved-preview identity, desktop and mobile overflow, script isolation, and frame cleanup.",
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
