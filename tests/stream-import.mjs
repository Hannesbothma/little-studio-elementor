import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
try {
  const tab = await browser.newPage();
  await tab.goto(
    (process.env.LSE_TEST_URL || "http://127.0.0.1:9555") +
      "/wp-admin/admin.php?page=little-studio-elementor",
    { waitUntil: "domcontentloaded", timeout: 90000 },
  );
  await tab.waitForFunction(() => window.LSEAdmin && window.LSE_CONFIG);
  const call = (action, input) =>
    tab.evaluate(([a, p]) => LSEAdmin.request(a, p), [action, input]);
  const converter_version = await tab.evaluate(
    () => LSE_CONFIG.conversionVersion,
  );
  const capture_id = randomUUID().replaceAll("-", "");
  const home = {
    key: "home",
    title: "First room",
    url: "https://rooms.example/",
    slug: "first-room",
  };
  const room = {
    key: "room",
    title: "Second room",
    url: "https://rooms.example/room/",
    slug: "second-room",
    parent_key: "home",
  };
  const metadata = {
    converter_version,
    capture_id,
    site_id: "stream-" + capture_id,
    title: "Streaming test",
    pages: [home],
    site: { home_key: "home", navigation: [] },
    layout: "elementor_canvas",
  };
  const first = await call("stream_prepare", metadata);
  assert.equal(first.background.phase, "waiting");
  const job = first.id;
  const initial = first.pages[0].id;
  const body = (key) => ({
    job,
    key,
    compact: true,
    css: "",
    elements: [
      {
        id: "abcd1234",
        elType: "widget",
        widgetType: "heading",
        settings: { title: key + " title" },
        elements: [],
      },
    ],
  });
  const missing = {
    key: "unavailable",
    title: "Unavailable",
    url: home.url + "unavailable/",
  };
  const firstBody = body("home");
  firstBody.elements[0].settings.link = { url: room.url };
  firstBody.elements.push({
    id: "f0123abc",
    elType: "widget",
    widgetType: "button",
    elements: [],
    settings: {
      text: "Book",
      link: { url: room.url + "?coupon=x%2Fy&coupon=z&page_id=99#rates" },
    },
  });
  firstBody.elements.push({
    id: "a0123bcd",
    elType: "widget",
    widgetType: "html",
    elements: [],
    settings: {
      html:
        '<a href="' +
        room.url +
        '#tour">Tour</a><a href="' +
        missing.url +
        '">Unavailable</a><a href="https://outside.example/">External</a>',
    },
  });
  const tick = (id = job) =>
    call("test", { operation: "background-cron", kind: "import", queue: id });
  await assert.rejects(call("finish", { job }), /still being discovered/);
  await call("stage_page", firstBody);
  assert.equal((await call("stage_page", firstBody)).staged, true);
  assert.equal(await tick(), true);
  const preview = await call("status", { job });
  assert.equal(preview.state, "importing");
  assert.equal(preview.pages[0].done, true);
  assert.equal(preview.background.phase, "waiting");
  assert.equal(await tick(), false);
  await call("test", { operation: "stream-edit-fields", id: initial });

  const other = await call("stream_prepare", {
    ...metadata,
    capture_id: randomUUID().replaceAll("-", ""),
  });
  assert.notEqual(other.id, job);
  assert.equal((await call("stream_prepare", metadata)).pages[0].id, initial);
  await call("stage_page", { ...body("home"), job: other.id });
  assert.equal(
    (await call("capture_cancel", { capture: other.stream.capture_id }))
      .cancelled,
    true,
  );
  assert.equal(
    (await call("capture_cancel", { capture: other.stream.capture_id }))
      .cancelled,
    true,
  );
  assert.equal(
    (await call("background_status", { job: other.id })).phase,
    "cancelled",
  );
  assert.equal(
    (await call("stream_cancel", { job: other.id })).phase,
    "cancelled",
  );
  assert.equal(
    (await call("stream_cancel", { job: other.id })).phase,
    "cancelled",
  );
  assert.equal(await tick(other.id), false);
  await assert.rejects(
    call("stage_page", { ...body("home"), job: other.id }),
    /cannot accept/,
  );

  const alias = room.url + "?suite=2";
  const gallery = {
    key: "gallery",
    title: "Gallery",
    url: home.url + "gallery/",
  };
  const inventory = {
    job,
    pages: [{ ...room, url_aliases: [alias] }, missing, gallery],
    inventory_revision: 2,
    site: {
      home_key: "home",
      navigation: [
        { label: "Second room", key: room.key },
        {
          label: "Room rates",
          key: room.key,
          url: room.url + "?coupon=a#rates",
        },
        { label: "Unavailable source", key: missing.key, url: "" },
      ],
    },
    capture: {
      source: home.url,
      complete: true,
      warnings: [],
      failed_resources: [],
    },
  };
  await call("test", { operation: "stream-interrupt-reservation" });
  await assert.rejects(
    call("stream_append", inventory),
    /Interrupted draft reservation/,
  );
  const interruptedPost = await call("test", {
    operation: "stream-interrupted-post",
  });
  assert.ok(interruptedPost > 0);
  const appended = await call("stream_append", inventory);
  const next = appended.pages.find((p) => p.key === room.key);
  assert.equal(next.id, interruptedPost);
  assert.equal(next.parent_key, "home");
  assert.ok(appended.map[alias].includes("suite=2"));
  assert.equal((await call("stream_append", inventory)).pages[1].id, next.id);
  assert.equal(
    (await call("stream_prepare", metadata)).site.navigation[0].key,
    room.key,
  );
  await assert.rejects(
    call("stream_append", { job, pages: [{ ...room, url: home.url }] }),
    /different URL/,
  );
  await assert.rejects(call("stream_seal", { job }), /still being prepared/);
  await call("skip_page", {
    job,
    key: missing.key,
    reason: "Unavailable during capture",
  });
  const roomBody = body("room");
  roomBody.elements[0].settings.link = { url: home.url };
  roomBody.elements.push(
    {
      id: "7070abcd",
      elType: "widget",
      widgetType: "button",
      settings: {
        text: "Home tour",
        link: { url: home.url + "?offer=s#tour" },
      },
      elements: [],
    },
    {
      id: "7070abce",
      elType: "widget",
      widgetType: "html",
      settings: { html: '<a href="' + home.url + '#intro">Introduction</a>' },
      elements: [],
    },
  );
  await call("stage_page", roomBody);
  assert.equal(await tick(), true);
  const galleryId = appended.pages.find((p) => p.key === gallery.key).id;
  const galleryBody = body(gallery.key);
  galleryBody.elements[0].settings.link = { url: home.url + "#from-gallery" };
  await call("stage_page", galleryBody);
  assert.equal(await tick(), true);
  await call("test", { operation: "stream-open-editor", id: galleryId });
  await call("test", { operation: "stream-open-editor", id: next.id });
  await call("test", { operation: "stream-race-link-update", id: initial });
  assert.equal((await call("stream_seal", { job })).sealed, true);
  assert.equal(
    (await call("capture_cancel", { capture: capture_id })).cancelled,
    true,
  );
  assert.notEqual(
    (await call("background_status", { job })).phase,
    "cancelled",
  );
  await assert.rejects(
    call("stream_append", { job, pages: [room] }),
    /no longer accepts/,
  );
  assert.equal((await call("stage_page", body("room"))).staged, true);
  for (
    let i = 0;
    i < 12 && (await call("background_status", { job })).phase !== "ready";
    i++
  ) {
    assert.equal(await tick(), true);
  }
  const ready = await call("status", { job });
  assert.equal(ready.state, "ready");
  assert.equal(ready.pages.length, 4);
  assert.deepEqual(
    ready.pages.filter((p) => !p.skipped).map((p) => [p.id, p.done]),
    [
      [initial, true],
      [next.id, true],
      [galleryId, true],
    ],
  );
  assert.equal(ready.pages[0].changed, true);
  assert.equal(ready.pages[1].changed, false);
  const inspected = await call("test", { operation: "inspect", id: initial });
  const byId = Object.fromEntries(
    inspected.elements.map((node) => [node.id, node.settings]),
  );
  assert.equal(byId.abcd1234.title, "Edited during reconciliation");
  assert.equal(ready.pages[0].link_conflicts, 1);
  assert.equal(byId.abcd1234.link.url, "https://editor.example/changed/");
  const booked = new URL(byId.f0123abc.link.url);
  assert.equal(booked.searchParams.get("page_id"), String(next.id));
  assert.deepEqual(booked.searchParams.getAll("coupon"), ["x/y", "z"]);
  assert.equal(booked.hash, "#rates");
  const hrefs = await tab.evaluate(
    (html) =>
      [
        ...new DOMParser()
          .parseFromString(html, "text/html")
          .querySelectorAll("a"),
      ].map((a) => a.getAttribute("href")),
    byId.a0123bcd.html,
  );
  assert.deepEqual(hrefs, [
    next.url + "#tour",
    missing.url,
    "https://outside.example/",
  ]);
  assert.deepEqual(ready.reports.home.stream_links, {
    updated: 2,
    edited: 1,
    unresolved: 1,
  });
  assert.equal(ready.reports.room.stream_links.pending_native, 3);
  assert.equal(
    await tab.evaluate((job) => LSEReports.finalReady(job), ready),
    false,
  );
  assert.equal(ready.timing?.report_ready_ms, undefined);
  const locked = await call("test", { operation: "inspect", id: next.id });
  assert.equal(locked.elements[0].settings.link.url, home.url);
  const localHome = ready.pages[0].url;
  const view = (id = next.id) =>
    call("test", { operation: "stream-link-view", id });
  const materialize = (expire = false) =>
    call("test", { operation: "stream-materialize-test", id: next.id, expire });
  const before = await view();
  assert.equal(before.pending, true);
  assert.equal(before.editor[1].settings.link.url, localHome + "&offer=s#tour");
  const renderedLinks = async (html) =>
    tab.evaluate(
      (markup) =>
        [
          ...new DOMParser()
            .parseFromString(markup, "text/html")
            .querySelectorAll("a[href]"),
        ].map((link) => link.getAttribute("href")),
      html,
    );
  assert.ok(
    (await renderedLinks(before.render)).includes(localHome + "#intro"),
  );
  assert.equal(await materialize(), true);
  assert.equal(
    (await call("test", { operation: "inspect", id: next.id })).elements[0]
      .settings.link.url,
    home.url,
  );
  for (const status of ["private", "trash"]) {
    await call("test", {
      operation: "stream-target-status",
      id: initial,
      status,
    });
    assert.equal(
      (await view()).editor[1].settings.link.url,
      home.url + "?offer=s#tour",
    );
  }
  await call("test", {
    operation: "stream-target-status",
    id: initial,
    status: "draft",
  });
  assert.equal(
    await call("test", { operation: "stream-save-open-document", id: next.id }),
    true,
  );
  const nativeSaved = (
    await call("test", { operation: "inspect", id: next.id })
  ).elements;
  assert.equal(nativeSaved[0].settings.title, "Saved by the open editor");
  assert.equal(
    nativeSaved[0].settings.link.url,
    "https://editor.example/explicit/",
  );
  assert.equal(nativeSaved[1].settings.link.url, localHome + "&offer=s#tour");
  assert.ok(
    (await renderedLinks(nativeSaved[2].settings.html)).includes(
      localHome + "#intro",
    ),
  );
  await call("test", {
    operation: "stream-target-status",
    id: initial,
    status: "private",
  });
  assert.equal(
    (await view()).editor[1].settings.link.url,
    home.url + "?offer=s#tour",
  );
  await call("test", {
    operation: "stream-target-status",
    id: initial,
    status: "draft",
  });
  assert.equal(await materialize(true), true);
  assert.equal(await materialize(), false);
  assert.equal((await view()).pending, false);
  assert.equal(
    (await call("status", { job })).reports.room.stream_links.pending_native,
    0,
  );
  // Publish from WordPress Pages while the field update is still deferred by an editor lock.
  await call("test", {
    operation: "stream-target-status",
    id: galleryId,
    status: "publish",
  });
  // A public page cannot point visitors to a private draft during projection.
  assert.equal(
    (await view(galleryId)).editor[0].settings.link.url,
    home.url + "#from-gallery",
  );
  await call("test", {
    operation: "stream-target-status",
    id: initial,
    status: "publish",
  });
  assert.equal(
    (await view(galleryId)).editor[0].settings.link.url,
    localHome + "#from-gallery",
  );
  const beforeClose = await call("test", {
    operation: "inspect",
    id: galleryId,
  });
  assert.equal(
    beforeClose.elements[0].settings.link.url,
    home.url + "#from-gallery",
  );
  assert.equal(
    await call("test", {
      operation: "stream-materialize-test",
      id: galleryId,
      expire: true,
    }),
    true,
  );
  const afterClose = await call("test", {
    operation: "inspect",
    id: galleryId,
  });
  assert.equal(
    afterClose.elements[0].settings.link.url,
    localHome + "#from-gallery",
  );
  const stored = await call("status", { job });
  assert.equal(
    stored.pages.find((page) => page.key === gallery.key).changed,
    true,
  );
  assert.equal(stored.reports.room.stream_links.updated, 2);
  assert.equal(stored.reports.room.stream_links.edited, 1);
  assert.equal(stored.reports.gallery.stream_links.pending_native, 0);
  assert.equal(
    await tab.evaluate(
      (job) => LSEReports.finalReady({ ...job, media: { pending: 0 } }),
      stored,
    ),
    true,
  );
  assert.equal(stored.pages.find((p) => p.key === room.key).changed, true);
  assert.equal((await call("stream_seal", { job })).phase, "ready");
  const menu = await call("test", {
    operation: "stream-menu-items",
    id: ready.menu,
  });
  assert.equal(menu.find((i) => i.label === "Second room").type, "post_type");
  assert.equal(
    menu.find((i) => i.label === "Unavailable source").url,
    missing.url,
  );
  const rateLink = new URL(menu.find((i) => i.label === "Room rates").url);
  assert.equal(rateLink.searchParams.get("page_id"), String(next.id));
  assert.equal(rateLink.searchParams.get("coupon"), "a");
  assert.equal(rateLink.hash, "#rates");
  console.log(
    "Verified streaming prepare, stable draft IDs, early save, waiting, replay, stale inventory, alias, seal, finish and cancellation.",
  );
} finally {
  await browser.close();
}
