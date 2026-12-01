import assert from "node:assert/strict";
import { chromium } from "playwright";

const origin = process.env.LSE_TEST_URL || "http://127.0.0.1:9416";
const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  await tab.goto(origin + "/wp-admin/admin.php?page=little-studio-elementor");
  await tab.waitForFunction(() => window.LSECapture && window.LSEReports);
  const site = "https://source.example";
  const image =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lS8AAAAASUVORK5CYII=";
  const page = (url, html, requested = url) => ({
    kind: "page",
    type: "text/html",
    url,
    requested,
    data: Buffer.from(html).toString("base64"),
  });
  const asset = (name, type, data) => ({
    kind: "asset",
    type,
    url: site + "/" + name,
    requested: site + "/" + name,
    data,
  });
  const records = [
    page(
      site + "/bad%zz/",
      "<title>Malformed URL</title><main><p>Still present</p></main>",
    ),
    page(
      site + "/lodge/",
      `<meta NAME="ROBOTS" content="follow"><meta name="robots" content="none"><main>
      <h1>Guest Lodge</h1><a id="rooms"></a><a href="  #rooms  ">Room details</a>
      <figure><img alt="Pool" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-ll-src="/pool.png"><figcaption>Pool terrace</figcaption></figure>
      <a href="/tour/" target="_blank" rel="noopener nofollow"><img src="/pool.png" alt="Tour"></a>
      <picture><source media="(max-width:700px)" data-lazy-srcset="/pool.png 1x, /pool-large.png 2x"><img data-original-src="/pool.png" alt="Picture"></picture>
      <video src="/lodge.mp4" poster="/pool.png" controls muted loop preload="metadata"></video>
      <video src="/lodge.mp4" controls><track kind="captions" src="/en.vtt" srclang="en" label="English"></video>
      <a href="/policies.pdf#page=2">Policies</a>
      <a href="/lodge/delux-family-rooms/#features">Discover More</a>
      <a href="/lodge/deluxe-family-rooms/">Deluxe rooms</a>
      <a href="/lodge/twi-family-rooms/">Ambiguous link</a>
      <a href="/lodge/twin-family-rooms/">Twin rooms</a>
      <a href="/lodge/garn-view-rooms/">Temporary failure</a>
      <a href="/lodge/gardn-view-rooms/">A different room</a>
      <input type="image" src="/pool.png" aria-label="Search">
      </main>`,
      site + "/",
    ),
    asset("pool.png", "image/png", image),
    asset("pool-large.png", "image/png", image),
    asset(
      "lodge.mp4",
      "video/mp4",
      Buffer.from("fixture media marker").toString("base64"),
    ),
    asset(
      "en.vtt",
      "text/plain",
      Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nWelcome").toString(
        "base64",
      ),
    ),
    asset(
      "policies.pdf",
      "application/octet-stream",
      Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),
    ),
  ];
  const duplicate = site + "/lodge/?itemId=terrace&p=99";
  const different = site + "/lodge/?category=rooms";
  records.push(
    { ...records[1], url: duplicate, requested: duplicate },
    page(different, "<title>Only rooms</title><main><h1>Rooms</h1></main>"),
    ...[
      "deluxe-family-rooms",
      "twin-family-rooms",
      "twig-family-rooms",
      "gardn-view-rooms",
    ].map((slug) =>
      page(
        site + "/lodge/" + slug + "/",
        `<title>${slug}</title><main><h1>Rooms</h1></main>`,
      ),
    ),
  );
  const result = await tab.evaluate(
    async ({ site, records, duplicate, different }) => {
      const rewrite = LSEConverter.rewrite;
      const maps = new Set(),
        phases = [];
      const project = await (async () => {
        LSEConverter.rewrite = (text, map) => {
          maps.add(map);
          return rewrite(text, map);
        };
        try {
          return await LSECapture.packageWebsite(
            site + "/",
            records,
            [],
            (phase) => phases.push(phase),
            [
              ["delux-family-rooms", 404],
              ["twi-family-rooms", 410],
              ["garn-view-rooms", 503],
            ].map(([slug, status]) => ({
              url: site + "/lodge/" + slug + "/",
              kind: "page",
              status,
            })),
          );
        } finally {
          LSEConverter.rewrite = rewrite;
        }
      })();
      const captured = project.assets[0];
      const bytesHash = [
        ...new Uint8Array(
          await crypto.subtle.digest("SHA-256", captured.bytes),
        ),
      ]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      const verifiedHash = LSECapture.getAssetHash(captured);
      const copiedHash = LSECapture.getAssetHash({
        ...captured,
        hash: bytesHash,
      });
      const originalData = captured.data;
      captured.data = "data:image/png;base64,AA==";
      const changedHash = LSECapture.getAssetHash(captured);
      captured.data = originalData;
      const source = project.pages[0];
      const draft = await LSEAdmin.request("start", {
        fingerprint: crypto.randomUUID().replaceAll("-", "").repeat(2),
        site_id: project.site_id,
        title: source.title,
        pages: [{ ...source, html: undefined, css: undefined, js: undefined }],
        site: { home_key: source.key },
        layout: "elementor_canvas",
      });
      const aliasQuery = new URL(draft.map[duplicate]).searchParams;
      const document = new DOMParser().parseFromString(
        source.html,
        "text/html",
      );
      const current = await LSEConverter.convert(project, source, {
        preserveCSS: true,
      });
      const flattened = (items) =>
        items.flatMap((item) => [item, ...flattened(item.elements || [])]);
      const tree = flattened(current.elements);
      const caption = tree.find(
        (item) => item.widgetType === "image" && item.settings.caption,
      );
      const video = tree.find((item) => item.widgetType === "video");
      const linked = tree.find(
        (item) => item.widgetType === "image" && item.settings.link,
      );
      const report = LSEReports.journal(LSE_CONFIG, async () => ({
        recorded: [],
      })).report(
        {
          state: "ready",
          title: "Fixture",
          pages: [{ key: "lodge", title: "Guest Lodge", skipped: true }],
          skipped_assets: { x: { name: "gate.jpg", reason: "Rejected" } },
          reports: { lodge: { warnings: ["Needs a review"] } },
          capture: {
            warnings: ["Could not package " + site + "/unavailable/: HTTP 404"],
            failed_resources: [
              { url: site + "/unavailable/", kind: "page", status: 404 },
            ],
          },
        },
        null,
        "",
      );
      return {
        title: source.title,
        hashes: { bytesHash, verifiedHash, copiedHash, changedHash },
        reusedMediaMap: maps.size === 1 && Object.isFrozen([...maps][0]),
        phases,
        distinctQueryKept: project.pages.some((page) => page.url === different),
        alias: source.url_aliases,
        mappedAlias: {
          draft: Number(aliasQuery.get("page_id")),
          selectedImage: aliasQuery.get("itemId"),
          reserved: aliasQuery.get("p"),
        },
        draftId: draft.pages[0].id,
        home: project.site.home_key === source.key,
        missingSlug: project.pages[1].slug,
        indexing: source.seo.indexing,
        repairedLinks: [
          ...document.querySelectorAll(
            'a[href*="family-rooms"],a[href*="view-rooms"]',
          ),
        ].map((link) => link.getAttribute("href")),
        repairWarnings: project.capture.warnings.filter((warning) =>
          warning.startsWith("Repaired broken internal link"),
        ),
        image: caption?.settings,
        video: video?.settings,
        linked: linked?.settings.link,
        bookmark: tree.find((item) => item.settings._element_id === "rooms")
          ?.elType,
        fragment: document.querySelector('a[href="#rooms"]')?.textContent,
        sources: document
          .querySelector("picture source")
          .getAttribute("srcset"),
        input: document.querySelector("input").getAttribute("src"),
        track: tree.some(
          (item) =>
            item.widgetType === "html" && /<track/.test(item.settings.html),
        ),
        assetURLs: project.assets.map(({ type, url }) => [type, url]),
        policy: document
          .querySelector('a[href*="pdf#page"]')
          .getAttribute("href"),
        report,
      };
    },
    { site, records, duplicate, different },
  );
  assert.equal(result.title, "Guest Lodge");
  assert.equal(result.hashes.verifiedHash, result.hashes.bytesHash);
  assert.equal(result.hashes.copiedHash, null);
  assert.equal(result.hashes.changedHash, null);
  assert.equal(result.reusedMediaMap, true);
  assert.deepEqual(result.phases, [
    ...Array.from(
      { length: 7 },
      (_, index) => "Packaging page " + (index + 1) + " of 7",
    ),
    "Rewriting packaged media references",
    "Validating captured page data",
  ]);
  assert(result.distinctQueryKept);
  assert.deepEqual(result.alias, [duplicate]);
  assert.deepEqual(result.mappedAlias, {
    draft: result.draftId,
    selectedImage: "terrace",
    reserved: null,
  });
  assert(result.home);
  assert.equal(result.missingSlug, "bad-zz");
  assert.equal(result.indexing, "noindex");
  assert.deepEqual(
    result.repairedLinks,
    [
      "/lodge/deluxe-family-rooms/#features",
      "/lodge/deluxe-family-rooms/",
      "/lodge/twi-family-rooms/",
      "/lodge/twin-family-rooms/",
      "/lodge/garn-view-rooms/",
      "/lodge/gardn-view-rooms/",
    ].map((path) => site + path),
  );
  assert.deepEqual(result.repairWarnings, [
    `Repaired broken internal link · ${site}/lodge/delux-family-rooms/ → ${site}/lodge/deluxe-family-rooms/`,
  ]);
  assert.equal(result.image.caption_source, "custom");
  assert.equal(result.image.caption, "Pool terrace");
  assert.equal(result.image.lse_image_alt, "Pool");
  assert.equal(result.linked.is_external, "on");
  assert.equal(result.linked.nofollow, "on");
  assert.equal(result.bookmark, "container");
  assert.equal(result.fragment, "Room details");
  assert.match(result.sources, /1x, .+ 2x/);
  assert(result.input.startsWith("https://little-studio-assets.invalid/"));
  assert.equal(result.video.video_type, "hosted");
  assert.equal(result.video.controls, "yes");
  assert.equal(result.video.mute, "yes");
  assert.equal(result.video.loop, "yes");
  assert.equal(result.video.preload, "metadata");
  assert(
    result.video.poster.url.startsWith("https://little-studio-assets.invalid/"),
  );
  assert(result.track);
  assert(
    result.assetURLs.some(
      ([type, url]) => type === "text/vtt" && url.endsWith(".vtt"),
    ),
  );
  const pdf = result.assetURLs.find(([type]) => type === "application/pdf")[1];
  assert.equal(result.policy, pdf + "#page=2");
  assert.match(result.report, /Skipped 1 page\(s\) \| 1 file\(s\)/);
  assert.match(result.report, /Guest Lodge \[lodge\] · Needs a review/);
  assert.equal((result.report.match(/HTTP 404/g) || []).length, 1);
  const slide = await tab.evaluate(async () => {
    const source = LSEConverter.fromHTML(
      "<style>.swiper-slide{height:600px}.swiper-slide-bg{background-position:25% 75%;background-image:url(https://source.example/home.jpg)}@media(max-width:767px){.swiper-slide-bg{background-position:70% 20%}}</style>" +
        '<section><div data-widget_type="slides.default"><div class="elementor-slides-wrapper"><div class="swiper-wrapper"><div class="swiper-slide elementor-repeater-item-1234567"><div class="swiper-slide-bg"></div><div class="swiper-slide-inner"><div class="swiper-slide-contents"><div class="elementor-slide-heading">Featured room</div></div></div></div></div><div class="swiper-pagination"></div></div></div></section>',
      "hero.html",
    );
    LSE_CONFIG.widgets.push("slides");
    try {
      const result = await LSEConverter.convert(source, source.pages[0], {
        preserveCSS: true,
      });
      const all = (items) =>
        items.flatMap((item) => [item, ...all(item.elements || [])]);
      const widget = all(result.elements).find(
        (item) => item.widgetType === "slides",
      );
      return { navigation: widget?.settings.navigation, css: result.css };
    } finally {
      LSE_CONFIG.widgets.pop();
    }
  });
  assert.equal(slide.navigation, "dots");
  assert.match(
    slide.css,
    /elementor-repeater-item-1234567 \.swiper-slide-bg\{background-position:25% 75%\}/,
  );
  assert.match(
    slide.css,
    /@media\(max-width:767px\)\{[^{}]*elementor-repeater-item-1234567 \.swiper-slide-bg\{background-position:70% 20%\}/,
  );
  console.log(
    "Verified portable capture and editable native media controls, with deduplicated and named reports.",
  );
} finally {
  await browser.close();
}
