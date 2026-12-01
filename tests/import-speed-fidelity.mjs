import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compareFullPages } from "./image-pixels.mjs";
import { handleEditorPrompts } from "./editor-prompts.mjs";

function nativeCounts(tree, counts = { widgets: 0, fallbacks: 0, types: {} }) {
  for (const node of tree || []) {
    if (node.elType === "widget") {
      counts.types[node.widgetType] = (counts.types[node.widgetType] || 0) + 1;
      if (node.widgetType === "html") counts.fallbacks++;
      else counts.widgets++;
    }
    nativeCounts(node.elements, counts);
  }
  return counts;
}

async function layout(tab) {
  return tab.evaluate(async () => {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 2000)),
    ]);
    await Promise.all(
      [...document.images]
        .filter((i) => i.loading !== "lazy")
        .map((i) =>
          Promise.race([
            i.decode().catch(() => {}),
            new Promise((r) => setTimeout(r, 800)),
          ]),
        ),
    );
    const body = document.querySelector(".lse-imported-site") || document.body;
    const headings = [...body.querySelectorAll("h1,h2,h3,h4")].filter(
      (h) => h.getBoundingClientRect().width > 0,
    );
    const images = [...body.querySelectorAll("img")].filter(
      (i) => i.getBoundingClientRect().width > 0,
    );
    const rect = (node) => {
      if (!node) return null;
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    const seen = new Set(),
      renderedMedia = [];
    for (const node of body.querySelectorAll("*")) {
      const bounds = rect(node);
      if (
        !bounds.width ||
        !bounds.height ||
        bounds.y + bounds.height <= 0 ||
        bounds.y >= innerHeight ||
        bounds.x >= innerWidth ||
        bounds.x + bounds.width <= 0
      )
        continue;
      if (node.matches("img"))
        renderedMedia.push({
          kind: "img",
          url: node.currentSrc || node.src,
          alt: node.alt,
          bounds,
        });
      for (const pseudo of [null, "::before", "::after"]) {
        const image = getComputedStyle(node, pseudo).backgroundImage;
        if (!image.includes("url(")) continue;
        for (const match of image.matchAll(/url\(["']?(.*?)["']?\)/g)) {
          const url = match[1],
            key = JSON.stringify([url, bounds]);
          if (!seen.has(key))
            renderedMedia.push({ kind: "background", url, bounds });
          seen.add(key);
        }
      }
    }
    const roomMenu = [...body.querySelectorAll("a")].find(
      (a) =>
        a.textContent.trim() === "Guest House" &&
        a.getBoundingClientRect().width,
    );
    const tab = [...body.querySelectorAll('[role="tab"]')].find(
      (node) => node.getBoundingClientRect().width,
    );
    const hero = [
      ...body.querySelectorAll(
        ".elementor-slide-heading,.lse-source-elementor-slide-heading",
      ),
    ].find((n) => n.getBoundingClientRect().width);
    const first = headings.find((h) => h.tagName === "H1") || headings[0];
    const bounds = first?.getBoundingClientRect();
    return {
      title: first?.textContent.trim(),
      firstHeading: bounds && {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        fontSize: getComputedStyle(first).fontSize,
      },
      overflow: Math.max(
        0,
        document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
      visibleImages: images.length,
      loadedImages: images.filter((img) => img.complete && img.naturalWidth)
        .length,
      headings: headings.length,
      renderedMedia,
      hero: hero && {
        text: hero.textContent.trim(),
        fontSize: getComputedStyle(hero).fontSize,
        bounds: rect(hero),
      },
      navBounds: rect(roomMenu),
      tab: tab && {
        bounds: rect(tab),
        border: getComputedStyle(tab).borderTopWidth,
      },
      cardCount: body.querySelectorAll(".product_pod,.lse-source-product_pod")
        .length,
      services: [
        ...new Set(
          [...body.querySelectorAll("a[href]")]
            .map((a) => a.href)
            .filter((url) =>
              /book\.nightsbridge|wa\.me|tripadvisor|google\..*review|maps\.app\.goo/i.test(
                url,
              ),
            ),
        ),
      ],
    };
  });
}

export async function verifySavedPreviews({
  browser,
  context,
  input,
  job,
  rpc,
  output,
}) {
  const records = new Map();
  for (const r of input.records) {
    records.set(r.url, r);
    if (r.requested) records.set(r.requested, r);
  }
  const source = await browser.newPage();
  const preview = await context.newPage();
  const local = new URL(job.pages[0].preview_url).origin;
  const imageHashes = new Map();
  async function identifyMedia(items, isPreview) {
    for (const item of items) {
      if (!item.url || item.url.startsWith("data:")) continue;
      const url = item.url.split("#")[0];
      if (!imageHashes.has(url)) {
        let bytes;
        if (isPreview && new URL(url).origin === local) {
          const response = await context.request.get(url);
          if (response.ok()) bytes = await response.body();
          await response.dispose();
        } else if (records.has(url))
          bytes = Buffer.from(records.get(url).data, "base64");
        imageHashes.set(
          url,
          bytes && createHash("sha256").update(bytes).digest("hex"),
        );
      }
      item.sha256 = imageHashes.get(url);
    }
  }
  const externalAssets = new Set(),
    failedLocal = new Set();
  preview.on("response", (response) => {
    if (response.url().startsWith(local) && response.status() >= 400)
      failedLocal.add(response.url());
  });
  await source.route("**/*", (route) => {
    const record = records.get(route.request().url().split("#")[0]);
    return record
      ? route.fulfill({
          contentType: record.type,
          body: Buffer.from(record.data, "base64"),
        })
      : route.abort();
  });
  await preview.route("**/*", (route) => {
    const req = route.request();
    if (new URL(req.url()).origin === local) return route.continue();
    if (["image", "font", "stylesheet", "media"].includes(req.resourceType()))
      externalAssets.add(req.url());
    return route.abort();
  });
  try {
    output.pages = [];
    output.roomChecks = [];
    output.viewportComparisons = [];
    const samples = input.source.includes("books.toscrape.com")
      ? job.pages.slice(0, 3)
      : job.pages.filter(
          (p) =>
            p.source_url === input.source ||
            /(?:executive-superior|deluxe-family)-rooms/.test(p.source_url),
        );
    for (const entry of job.pages) {
      const data = await rpc("test", { id: entry.id });
      const counts = nativeCounts(data.elements);
      assert(counts.widgets > 0, "No native widgets on " + entry.source_url);
      const response = await preview.goto(entry.preview_url, {
        waitUntil: "domcontentloaded",
      });
      assert.equal(response.status(), 200, entry.source_url);
      const links = await preview
        .locator(".lse-imported-site a[href]")
        .evaluateAll((anchors) => anchors.map((a) => a.href));
      const ownedIds = new Set(job.pages.map((p) => String(p.id)));
      const internalIds = links
        .map((href) => new URL(href).searchParams.get("page_id"))
        .filter(Boolean);
      assert(
        internalIds.every((id) => ownedIds.has(id)),
        "Internal page link resolves to another import",
      );
      const leaked = links.filter((href) =>
        job.pages.some((page) => href.split("#")[0] === page.source_url),
      );
      output.pages.push({
        source: entry.source_url,
        ...counts,
        linksToImportedPages: internalIds.length,
        linksToOriginalImportedPages: [...new Set(leaked)],
      });
    }
    for (const entry of samples) {
      for (const width of [390, 1024, 1440]) {
        const pictures = [];
        const measurements = [];
        for (const [i, tab] of [source, preview].entries()) {
          await tab.setViewportSize({ width, height: 900 });
          assert.equal(
            (
              await tab.goto(i ? entry.preview_url : entry.source_url, {
                waitUntil: "domcontentloaded",
              })
            ).status(),
            200,
          );
          await tab.addStyleTag({
            content:
              "#wpadminbar{display:none!important}html{margin-top:0!important}*,*::before,*::after{animation:none!important;transition:none!important}",
          });
          const measured = await layout(tab);
          await identifyMedia(measured.renderedMedia, !!i);
          measurements.push(measured);
          pictures.push(await tab.screenshot({ animations: "disabled" }));
        }
        output.viewportComparisons.push({
          source: entry.source_url,
          width,
          original: measurements[0],
          saved: measurements[1],
          viewportPixels: compareFullPages(...pictures),
        });
      }
    }
    for (const entry of samples.filter((p) =>
      /(?:executive-superior|deluxe-family)-rooms/.test(p.source_url),
    )) {
      await preview.setViewportSize({ width: 1440, height: 900 });
      await preview.goto(entry.preview_url, { waitUntil: "domcontentloaded" });
      const group = preview.locator(".elementor-widget-n-tabs").first();
      const features = group
        .getByRole("tab", { name: "Features", exact: true })
        .first();
      const description = group
        .getByRole("tab", { name: "Description", exact: true })
        .first();
      await features.click({ timeout: 15000 });
      assert.equal(await features.getAttribute("aria-selected"), "true");
      const featurePanel = await features.getAttribute("aria-controls");
      assert(await preview.locator('[id="' + featurePanel + '"]').isVisible());
      await description.focus();
      await description.press("Enter");
      assert.equal(await description.getAttribute("aria-selected"), "true");
      output.roomChecks.push({
        source: entry.source_url,
        pointer: true,
        keyboard: true,
      });
    }
    if (process.env.LSE_SPEED_PERSIST_EDIT !== "0") {
      // Use a normal draft save after fidelity measurement, then prove the change
      // survives a new editor load without publishing the disposable page.
      const edit = await context.newPage();
      try {
        const entry = samples.at(-1);
        await edit.goto(entry.edit_url, { waitUntil: "domcontentloaded" });
        const canvas = edit.frameLocator("#elementor-preview-iframe");
        const heading = canvas.locator(".elementor-widget-heading").first();
        await handleEditorPrompts(edit, heading);
        await heading.waitFor({ timeout: 90000 });
        await edit
          .locator("#elementor-loading")
          .waitFor({ state: "hidden", timeout: 90000 });
        const widget = await heading.getAttribute("data-id");
        await edit.waitForFunction(
          (id) => !!window.elementor?.getContainer?.(id)?.view,
          widget,
        );
        await edit.evaluate((id) => {
          const { view, model } = elementor.getContainer(id);
          return $e.run("panel/editor/open", { view, model });
        }, widget);
        const control = edit
          .locator(".elementor-control-title textarea")
          .first();
        const original = await control.inputValue();
        const replacement = "Verified saved benchmark heading";
        await control.fill(replacement);
        await canvas
          .getByRole("heading", { name: replacement, exact: true })
          .waitFor();
        await edit.evaluate(() => $e.run("document/save/draft"));
        await edit.reload({ waitUntil: "domcontentloaded" });
        await canvas
          .getByRole("heading", { name: replacement, exact: true })
          .waitFor({ timeout: 90000 });
        const persisted = await rpc("test", { id: entry.id });
        assert.equal(persisted.post.status, "draft");
        assert(JSON.stringify(persisted.elements).includes(replacement));
        output.persistedNativeEdit = {
          source: entry.source_url,
          original,
          widget,
        };
      } finally {
        await edit.close();
      }
    }
    output.externalAssets = [...externalAssets];
    output.failedLocalResources = [...failedLocal];
    const stale = output.pages.flatMap((page) =>
      page.linksToOriginalImportedPages.map(
        (url) => page.source + " -> " + url,
      ),
    );
    assert.deepEqual(
      stale,
      [],
      "Saved preview still links to captured original pages: " +
        stale.join(", "),
    );
  } finally {
    await preview.close();
    await source.close();
  }
}
