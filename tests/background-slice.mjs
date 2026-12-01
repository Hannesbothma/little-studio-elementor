import assert from "node:assert/strict";
import { chromium } from "playwright";
import { writeFile } from "node:fs/promises";

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(
    process.env.LSE_TEST_URL +
      "/wp-admin/admin.php?page=little-studio-elementor",
  );
  const { id, auth } = await page.evaluate(async () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({
      key: "page-" + i,
      title: "Worker slice " + i,
    }));
    const job = await LSEAdmin.request("prepare", {
      fingerprint: crypto.randomUUID().replaceAll("-", "").repeat(2),
      site_id: "slice-" + Date.now(),
      title: "Background save slice",
      pages,
      layout: "elementor_canvas",
      site: { home_key: pages[0].key },
    });
    for (const [i, p] of pages.entries()) {
      await LSEAdmin.request("stage_page", {
        job: job.id,
        key: p.key,
        elements: [
          {
            id: "a0b0c0d" + i,
            elType: "widget",
            widgetType: "heading",
            settings: { title: p.title },
            elements: [],
          },
        ],
      });
    }
    await LSEAdmin.request("background_start", { job: job.id });
    return {
      id: job.id,
      auth: { nonce: LSE_CONFIG.nonce, endpoint: LSE_CONFIG.ajax },
    };
  });
  await page.close();
  const rpc = async (action, payload) => {
    const response = await context.request.post(auth.endpoint, {
      form: {
        action: "lse_" + action,
        nonce: auth.nonce,
        payload: JSON.stringify(payload),
      },
    });
    const data = await response.json();
    assert.ok(data.success, JSON.stringify(data));
    return data.data;
  };
  const interrupt = process.argv.includes("--interrupt");
  const start = performance.now(),
    steps = [];
  for (let i = 0; i < 12; i++) {
    assert.ok(
      await rpc("test", {
        operation: "background-cron",
        kind: "import",
        queue: id,
        interrupt_after_checkpoint: interrupt && i === 1,
      }),
    );
    const { phase, position } = await rpc("background_status", { job: id });
    steps.push({ phase, position });
    if (!i)
      assert.equal(
        position,
        1,
        "The first saved draft must yield immediately.",
      );
    if (phase === "ready" || phase === "cancelled") break;
  }
  const elapsedMs = Math.round(performance.now() - start);
  const ready = await rpc("status", { job: id });
  assert.equal(ready.background.phase, interrupt ? "cancelled" : "ready");
  if (interrupt)
    assert.deepEqual(
      ready.pages.map((p) => p.done),
      [true, true, false, false, false],
    );
  else assert.equal(ready.state, "ready");
  const titles = [];
  for (const p of ready.pages.filter((p) => p.done)) {
    assert.ok(p.done);
    const current = await rpc("test", { operation: "inspect", id: p.id });
    const title = current.elements.find((n) => n.widgetType === "heading")
      ?.settings.title;
    assert.equal(title, p.title);
    titles.push(title);
  }
  if (process.argv.includes("--bounded")) {
    assert.ok(
      steps.length < 6,
      "Fast jobs should consume at least one follow-up checkpoint per request.",
    );
    for (let i = 1; i < steps.length; i++)
      assert.ok(steps[i].position - steps[i - 1].position <= 3);
  }
  const summary = { steps, elapsedMs, titles };
  if (process.argv[2] && !process.argv[2].startsWith("--"))
    await writeFile(process.argv[2], JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary));
} finally {
  await browser.close();
}
