import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const capture = await readFile("assets/capture.js", "utf8");
  const ids = [
    ...new Set(
      [...capture.matchAll(/\$\("#([\w-]+)"\)/g)].map((match) => match[1]),
    ),
  ];
  await page.route("https://fixture.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: ids.map((id) => '<div id="' + id + '"></div>').join(""),
    }),
  );
  await page.goto("https://fixture.test/");
  await page.evaluate(() => {
    window.LSE_CONFIG = { ajax: "/fixture", userId: 1 };
    window.LSEAdmin = {};
  });
  for (const file of ["native-elementor", "converter", "capture"])
    await page.addScriptTag({ path: "assets/" + file + ".js" });

  const result = await page.evaluate(async () => {
    const site = "https://source.example/";
    const menu =
      '<nav><ul><li><a href="/rooms/">Rooms</a><ul><li><a href="/rooms/#prices">Prices</a></li>' +
      '<li><a href="/rooms/?view=dates#dates">Dates</a></li></ul></li><li><a href="https://booking.example/rooms/" target="_blank">Book</a></li></ul></nav>';
    const records = [
      [site, "<title>Home</title>" + menu + menu],
      [site + "rooms/", "<title>Rooms</title><h1>Rooms</h1>"],
    ].map(([url, html]) => ({
      kind: "page",
      type: "text/html",
      requested: url,
      url,
      data: btoa(html),
    }));
    const project = await LSECapture.packageWebsite(site, records);
    const img = "https://source.example/images/room.jpg";
    const cdn = "https://cdn.example/images/room.jpg";
    const unknown = "https://missing.example/images/room.jpg";
    const session = LSEConverter.resourceSession({
      fonts: [],
      assets: [img, cdn, img + "?v=2"].map((url, index) => ({
        url,
        type: "image/jpeg",
        bytes: new Uint8Array([index + 1]),
      })),
    });
    const check = async (base, href) => {
      const src = '<img src="' + href + '">';
      const selected = [
        ...session.referencedPageAssets({ url: base, html: src }),
      ];
      const preview = await session.prepare(src, "", base);
      try {
        const output = LSEConverter.rewrite(src, preview.previewMap);
        const url = new DOMParser()
          .parseFromString(output, "text/html")
          .querySelector("img")
          .getAttribute("src");
        return [selected, preview.originalAssets.get(url) || url];
      } finally {
        preview.dispose();
      }
    };
    try {
      return {
        items: project.site.navigation,
        rooms: project.pages[1].key,
        results: await Promise.all([
          check(site, unknown),
          check(site, img),
          check(cdn, "/images/room.jpg"),
          check(site, "/images/room.jpg"),
          check(site, "/images/room.jpg?v=2"),
          check(site, "/images/room.jpg?v=3"),
          check(site, "/images/room.jpg.backup"),
        ]),
      };
    } finally {
      session.dispose();
    }
  });
  assert.deepEqual(result.items, [
    {
      key: result.rooms,
      label: "Rooms",
      url: "https://source.example/rooms/",
      children: [
        {
          key: result.rooms,
          label: "Prices",
          url: "https://source.example/rooms/#prices",
        },
        {
          key: result.rooms,
          label: "Dates",
          url: "https://source.example/rooms/?view=dates#dates",
        },
      ],
    },
    { label: "Book", url: "https://booking.example/rooms/", external: true },
  ]);
  assert.deepEqual(result.results, [
    [[], "https://missing.example/images/room.jpg"],
    [[0], "https://source.example/images/room.jpg"],
    [[1], "https://cdn.example/images/room.jpg"],
    [[0], "https://source.example/images/room.jpg"],
    [[2], "https://source.example/images/room.jpg?v=2"],
    [[], "/images/room.jpg?v=3"],
    [[], "/images/room.jpg.backup"],
  ]);
  console.log(
    "Captured menu hierarchy, stateful links, media origins and query variants passed.",
  );
} finally {
  await browser.close();
}
