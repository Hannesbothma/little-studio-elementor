# Little Studio to Elementor

A standalone WordPress plugin that imports a whole Little Studio website JSON as
new Elementor draft pages, including packaged media, fonts and internal links.

The plugin has its own **Studio to Elementor** sidebar entry below **Plugins**.
Headings, text, images, buttons and supported layouts become native Elementor
elements. Complex regions are reported and may use small editable HTML widgets.
Imports do not replace existing page content or publish the new drafts.

## Import from a website

Open **Studio to Elementor → Import from website**, paste a public URL and click
**Import website** to save all captured pages as drafts. Close the tab once
WordPress reports that the import is queued. Choose **Scan website** to pick
individual pages, change import options, or download a portable JSON.

A paired Chromium worker can also run the conversion while the WordPress tab
is closed. In this repository, run `npm ci` and `npx playwright install chromium`.
Run `node scripts/local-renderer.mjs https://your-wordpress-site.example --login`
and sign in with **Remember Me** selected. Start the same command without
`--login` and leave it running. Choose **Import all pages on my computer**
in the URL importer. You can close the tab as soon as the request is queued.

Use **Download JSON** on the review screen if you want a portable copy. The
bundle includes each page's Elementor 0.4 template, supporting styles, shared
media and internal links. Upload it to LS Elementor on another WordPress site
using **New import → Choose file**.

Main sections appear as separate top-level blocks in Elementor's Structure
panel. The converter keeps layout groups that use grid, flex, or other
nonstandard flow. It restores source wrappers for the rendered page so
styles and landmarks such as the skip-to-content target still work.
The homepage supplies one shared header and one shared footer for the import.
Edit them with **Edit site header** and **Edit site footer** next to the imported
website name. Matching pages display the shared pair while their Elementor
Structure panels contain the individual page blocks.

The plugin creates WordPress posts and media after you click Import. The host needs PHP DOM and
outbound HTTP/HTTPS. The results show if the crawl missed resources or the
converter retained HTML widgets. Review captured custom JavaScript before
enabling **Keep website interactions** during import. Checkout, login, and form
delivery require their destination services.

## Manage imported websites

Choose an imported website from the sidebar, then search or filter its pages. Select a page to open its inspector with **Edit in Elementor**, **Preview page**, title/address editing, Trash/restore, and recovery before the last update. New imports and page updates are reviewed in a dialog. Reports, shared sections, and homepage/menu setup are under **Import details**. On smaller screens, use the website selector and tap a page to open its inspector.

Use **Update from file** to update selected existing pages. Their WordPress IDs, addresses and publication status stay the same. Unselected pages are kept. Edited and published pages are initially deselected; replacing them requires the explicit checkbox and confirmation. A page changed after review is rejected. New page keys must be imported separately. Deleted pages must be restored before refreshing them.

A single HTML file can be imported as a new page or targeted at a selected existing page. Include inline CSS/JavaScript and embedded assets; external dependencies are not fetched during analysis. This does not accept arbitrary file types.

**Move import to Trash** immediately trashes the selected import’s pages and unused shared templates, including edited and published pages. It removes the import from the list and keeps its media and menu for restoration. **Delete import permanently** permanently deletes those pages and templates and removes the import from the list. The plugin checks and cleans up its files in batches and shows progress. Shared and protected files are kept. A page changed during removal stops the operation before any pages are touched.

A recoverable copy is kept before refreshing each page. **Restore before last update** in the page inspector is available until the page is edited again. It restores the previous page data and supporting metadata while keeping the current publication status. Existing WordPress revisions are also retained. The bulk remove-unedited-drafts action cannot delete pages as an undo of a refresh.

Older imports use an earlier change fingerprint. The first refresh may conservatively require replacement consent, even if you have not edited them. Subsequent refreshes use the current fingerprint.

## Maps and editor loading

Supported Google Maps address embeds become native Elementor Google Maps widgets with editable address, zoom and responsive height. Other remote frames remain excluded and are reported. Source frames never execute during conversion.

Captured CSS uses a cached stylesheet when its URLs can safely keep the same meaning. Relative URLs, SVG fragment references, remote upload storage and filesystem errors retain inline delivery. Shared headers/footers reuse page styling already covering their native IDs; independent template editing still includes the template’s supporting styles. This reduces duplicated CSS in previews and the editor without discarding styling. Hosting and other WordPress plugins can still affect editor response time.

## Imported appearance and scrolling

Source Elementor sticky settings are converted into **Imported scrolling** controls on the native element. Choose its edge, devices, responsive offsets, effects distance and optional parent bounds. This behavior uses the plugin’s own runtime and works independently of **Keep website interactions**. Source-specific scripts and unsupported scrolling effects still require review.

Image cropping, positioning, background, padding and borders target the actual image. Native image controls and **Imported image appearance** keep those settings editable. Containers also expose imported height/display and responsive colour overrides. Source lazy backgrounds are revealed before measurement; supported slideshow backgrounds and overlays use destination Elementor controls. Gallery photos and hover overlays are preserved.

Fluid source typography retains viewport sizes, unitless line heights, relative
letter spacing and font fallback stacks. Edit the primary font with Elementor's
Typography controls and the remaining stack under **Imported responsive styles**.
Imported layout controls retain responsive positioning, flex basis and percentage
image heights. Grid/flex alignment stays consistent when the source changes layout
mode at a breakpoint. Imported Flex direction and wrapping also work when the
source starts as a desktop Grid and becomes Flex on a narrower screen.

Source media-query thresholds are captured separately from Elementor's device
labels. Native sizes, spacing and layout start with scoped responsive variables;
editing the native control replaces its imported value. This preserves wider
phone and tablet layouts instead of applying the narrowest phone layout to both.

Imported horizontal/vertical overflow controls retain gallery clipping; native
stacking order keeps campaign text above image gradients. Text maximum width
targets the actual heading/text instead of its widget wrapper.

Shared-section finishing checkpoints one page per request, keeping large imports
within PHP memory limits while preserving resumability and edit protection.
Refreshing an unchanged shared section also updates its native settings while
preserving its template and element IDs. Script-created gallery controls retain
their source styling. Copied HTML roots keep their own box styles so the extra
widget wrapper does not double their padding or borders.

Replacing edited/published pages uses an accessible confirmation inside the
plugin after the replacement checkbox. Cancelling keeps the current content.

On Elementor versions supporting button containers, source actions and their child
labels become native editable containers/widgets instead of flattening the entire
header or footer into HTML. Gallery scripts can change the native image widget's
actual image. Known captured media references in scripts and data attributes are
rewritten to packaged files. Source analytics and WordPress/Elementor runtime
scripts are excluded; configure destination analytics separately. Complex forms,
dialogs, SVG markup and other unsupported regions still use editable HTML widgets
and are reported; this does not recreate ecommerce, login or form services.

Reports distinguish missing files, resources/styling needing review and features requiring setup. Informational capture notes are collapsed separately. A missing source stylesheet cannot be recovered merely by importing it again.

## Updates

Updates come from this public repository’s releases. No GitHub token, licence key
or activation code is needed in WordPress.

* **Look for newest update** checks the published release.
* **Update now** appears when a newer version is available.

Native WordPress automatic updates are initially enabled for this plugin. A later
choice to disable them in the Plugins screen is respected. WordPress cron, file
permissions and host-wide update settings continue to apply.

## Installation

Install the attached plugin ZIP from the [latest release](https://github.com/Hannesbothma/little-studio-elementor/releases/latest)
through WordPress’s normal plugin uploader. Elementor Core must be active.
Then open **Studio to Elementor** and choose the existing Little Studio JSON.

Use the attached `little-studio-elementor-VERSION.zip`, which has the correct
WordPress directory structure. GitHub’s automatically generated source archives
are intended for developers.

## Supported inputs and hosting resources

Accepts `little-studio-website` version 1, `code-canvas` version 1, and native
Elementor `0.4` page/section/header/footer template JSON. Native templates retain
their container/widget trees and responsive/page settings without HTML reconstruction.
Select `header.json`, `content.json` and `footer.json` together to assemble one
standalone draft page; this does not assign site-wide Theme Builder locations.
Use extracted JSON files, not a template-parts ZIP.

Native imports require unfiltered-HTML permission and the actual installed widgets.
Missing Pro/add-on widgets are named before import. Foreign attachment IDs are
cleared; external media stays on its original server unless packaged separately.
Source dynamic/global references need destination mapping. Template placeholders,
HTML regions and empty map addresses are reported rather than presented as functioning
features. Additional responsive breakpoints and Pro interactions need destination
verification. Native pages can also be stored in a Little Studio wrapper under
`pages[].elementor`, alongside packaged assets and ordinary pages.

Native `nav-menu` widgets can use `settings.lse_imported_menu: "yes"` to bind to
the import's WordPress menu. Define nested items in `site.navigation` with
`label`, a destination page `key`, optional source `url`, and `children`.
External items use `url` and optional `external: true`. Source URLs keep links
usable when importing a subset of pages. Header and footer widgets share the
same destination menu; source menu IDs must not be copied. Menu creation resumes
after interruption. A changed definition creates another owned menu, preserving
the prior menu and edits. This does not assign a theme menu location.


Packaged images, sanitised SVG, supported media/documents and font files are
registered in the Media Library. Identical imported files are reused.
Custom source JavaScript is retained; URL capture omits the source WordPress/Elementor framework runtime. Imported scripts pause inside the Elementor editor to keep its controls independent. Interactions default on when the importing
administrator has the required permission; enable them only for a trusted file.
Navigation and calculator regions retain their structure and responsive state
styles in HTML widgets, while ordinary content remains native Elementor elements.

Version 0.3.0 adds compressed authenticated REST saves with an AJAX fallback and a
shorter review screen. After updating, choose the same website JSON to rebuild
working drafts. Existing pages are preserved; old conversions are not rewritten.

Version 0.3.1 repairs update discovery and downloads through GitHub's public
release API, retaining verified standard downloads as an alternate route. If
your older updater reports HTTP 504, replace it once through WordPress's ZIP
uploader; its failing download route cannot reliably fetch this repair itself.
There is no need to reimport pages solely for the updater fix.

Conversion from HTML/CSS is heuristic. Exact appearance and arbitrary interactions
are not guaranteed. Review responsive layouts, typography, cropping, navigation,
animations and accessibility before publishing. Forms need a real submission
integration; checkout/account previews do not create ecommerce backends.
Shared imported sections are native saved sections, not Pro Theme Builder rules.
Keep the converter active for its supporting styles, fonts and shared sections.

Elementor Pro was not available for direct certification. The conversion base was
tested with Elementor Core 4.4.0, PHP 8.3 and WordPress 7.1.4. See `readme.txt` for
hosting constraints, behaviour and licensing considerations.

## Development and releases

No Composer or npm packages are required. PHP and ordinary browser JavaScript run
the plugin. Node 24 builds the distributable with built-in modules:

```sh
node scripts/package.mjs . dist
```

The package builder emits the WordPress ZIP and `update.json` together. It includes
only plugin files, never test fixtures, website projects or credentials.
Publish a GitHub release for the corresponding version tag and attach the
locally built ZIP and `update.json`. The tag, plugin header and version
constant must agree. The release workflow is available as a manual fallback.
The compatibility checks run in their own workflow.

## Licence

GPL-3.0-or-later. Elementor and Elementor Pro are separate products and are not
bundled. Import only assets and content you have permission to use.

## Repeatable testing

Install development tools with `npm install --no-save --no-package-lock @wp-playground/cli@3.1.63 playwright@1.65.0`, then `npx playwright install chromium` and `node tests/run.mjs`. The runner builds the actual plugin ZIP, installs it into an isolated WordPress Playground site (not over the development source), exercises import management and uses a simulated next-version package to test the native updater. On this workstation it also reads the current portfolio and Opu JSON for validation and representative conversion checks. The simulated package is never released. See `docs/TESTING.md` and `docs/TESTING-0.6.0.md`.

## Resource-map save repair and batching (0.7.2)

With 148 captured resource URLs, the old combined replacement expression could
exceed PHP's regex compilation limit. Replacement returned null, so valid CSS
was rejected at the end of the upload. The matcher now uses small expressions
across the complete map, merges matches against the original text, preserves
longest-match/URL boundaries and escaped JavaScript, and reports actual remapping
errors. It never substitutes an empty stylesheet to bypass validation.

Capture can deliver up to 32 small resources per request. Media groups follow
PHP's upload-count setting (20 on the test host, up to 32), with a host-aware work
budget and a soft 4 MB grouping target. Large individual files remain supported
within host resources. Every completed file/record retains its checkpoint.
Media groups share one job load/lock, attachment IDs use a cached lookup, and CSS
is rewritten once per save. Existing import identity is retained for retries.

A same-server batching comparison used 148 fresh 256×128 PNGs in a 19.5 MB native
website JSON. Import time was 91,350 ms with the old frontend queue and 40,529 ms
with the new queue; media requests fell from 37 to eight. Both used the fixed
backend to isolate batching. All 148 images loaded, custom interaction/state CSS
worked, and the resulting native heading was edited in Elementor. This is not a
claim of instant imports or universal conversion fidelity.

## Content-size repair and media imports (0.7.1)

The importer no longer imposes fixed CSS, source-code, shared-style, element-settings,
JSON-file, converted-payload, element-count, page-count or asset-count/byte quotas.
The website-link crawler also removes its automatic page/depth/resource/byte quotas.
WordPress/Elementor and hosting upload, memory and execution constraints still apply.
Metadata shape, permissions, file-type/content checks, safe public capture URLs and
concurrent-edit protection remain enforced. Work is checkpointed in small batches.

A failed 0.7.0 import can resume from the same JSON, selection and options after
updating; the conversion identity is retained, so confirmed uploads/pages are kept.
CSS selector lists now share declarations instead of repeating the complete block.
Media imported by the Suite builder can be reused after verifying its file hash.
Uploads can grow back to batches after temporary slow processing recovers.

## Preview, editor and media repairs (0.7.0)

Capture includes lazy images, gallery thumbnails and backgrounds. Source Elementor
photo grids become responsive native image widgets; captured font-face rules are
retained in saved previews. Source builder IDs/classes and framework scripts are
isolated from the destination Elementor runtime. Custom interactions still run
on the ordinary frontend when enabled, and pause in the editor iframe.

Images receive readable filenames and Media Library titles from alt text,
captions or meaningful source filenames, with page-name fallbacks. Identical
files are still reused. Custom attachment titles and existing media URLs are kept.
Combined draft preparation and acknowledged media mappings remove two redundant
WordPress requests per new import; URL rewriting also reuses compiled patterns.

To repair previously missing files, capture the source again, download its JSON,
select the existing website and use **Update from file**. Review the selected
pages and replacement consent. Their WordPress IDs and addresses are retained;
updating the plugin alone cannot recover media absent from an older capture.

## Faster capture and import (0.6.2)

Small captures and media uploads are batched to reduce WordPress bootstrap and
network overhead. Batches stop early when work is slow, preserving hosting time
budgets. Slow media processing automatically reduces subsequent upload groups,
so unfinished files are not repeatedly sent in large batches. Capture checkpoints are replayed after a lost response; successful
media uploads remain resumable. Large files use the existing individual upload.
Source metadata is parsed once per page, page conversion overlaps the preceding
save, and saves return compact acknowledgements. Final status, protections,
shared sections and native Elementor saving remain in place.

The converter caches source-asset lookups and parent geometry within each
viewport. All four responsive samples are retained. Version 0.6.2 supported 128 editable container levels. Version 0.7.1 removes
that plugin nesting cutoff and the fixed element/payload quotas. Native runtime
resource constraints still apply. Website-link capture uses a
short-lived temporary host file for its last batch checkpoint; normal completion
or cancellation removes it, and WordPress cron cleans abandoned checkpoints.


## Source CSS preservation (0.7.3)

Copied text, lists, SVG icons and other HTML content retain their scoped source
rules, variables, pseudo-elements, hover/focus and responsive styling. Every inline
source stylesheet participates, alongside packaged page/shared CSS. SVG IDs,
sanitized inline styles and source-content markers survive the import. Generated
HTML content selectors support both Elementor widget-wrapper layouts. Standalone
imported Canvas pages omit destination-theme stylesheets that would override the
source CSS; the WordPress-header/footer layout retains them. Native
headings and other supported controls remain editable.

After updating an existing installation, select the affected website and use
**Update from file** with its existing JSON. This rebuilds the saved CSS on the same
page IDs, with the normal review/backup and edited/published-page protections.
Updating the plugin or retrying an already completed import alone does not
reconvert it. If a stylesheet was absent from the captured JSON, capture again.

## Import correctness and recovery (0.8.0)

Source CSS variables now have their own namespace, and native controls retain
separate desktop/mobile values. Conversion preserves source selector wrappers,
automatic margins, supported positioning, image geometry and grid alignment.
Known Elementor background/slideshow settings are captured and reconstructed.
Captured navigation uses an independent toggle without loading the source builder
runtime into the destination editor.

Each reviewed refresh has a separate operation identity. Retrying that operation
is idempotent; starting another refresh with the same file actually reconverts it.
Converter output is versioned, stale browser tabs must reload, and an import
started by an earlier converter can be rebuilt on its existing page IDs after
review. Native-save recovery uses an immutable snapshot and small durable write
receipts. Job mutations acquire an owned lock before loading current state.
Shared components retain supporting CSS and responsive inherited variables, with
stable identities independent of preview URLs and random native element IDs.

Media batches adapt to measured processing time. Capture checkpoints append
individual records rather than rewriting the growing response; queues avoid
shifting every remaining item. Conversion previews use temporary blob URLs, and
raw capture buffers are released on completion/cancellation. Original image metadata remains available during import. On local storage, requested
derived image sizes run through a durable queue after the pages become ready;
WordPress background tasks and the open workspace resume it. Remote/offloaded
storage retains synchronous processing. Large originals and native image scaling
still take time; no instant or universal speed guarantee is made.

Missing capture resources remain visible in the JSON and import report, including
failed stylesheets. Temporary HTTP failures get bounded retries. CSS imports keep
layer/supports/media conditions and valid deep imports are not dropped simply for
their depth. Unsupported source runtimes and application backends still need
review; saving a draft does not certify exact visual fidelity.

Update normally in WordPress, then rebuild affected existing pages with **Update
from file**. Capture again first if the old JSON omitted background files. Existing
edits, publication status and shared-template changes retain review/backup
protections. Earlier SEO-provider metadata can require replacement review when
rebuilding with the expanded change checks.

Development dependencies are pinned in `package-lock.json`; use `npm ci`,
`npm run check:format` and `npm test`. The test matrix pins WordPress/PHP/Elementor
versions instead of treating a moving latest download as a compatibility result.
`node tests/seo-regression.mjs` also checks frontend metadata using pinned Yoast,
Rank Math and AIOSEO plugins in an isolated disposable WordPress installation.


## Precise errors and import work (0.11.0)

CSS validation identifies the page, field, selector, line, column, token, reason
and a bounded contextual snippet. It examines CSS context rather than rejecting
harmless comments, content strings or attribute selectors containing words such
as `javascript:`. Actual executable URLs, expressions, legacy executable
properties and unpackaged imports remain checked. The downloadable error report
includes the structured issue and transport timing without a PHP stack trace.

Retry repeats the current item. **Skip this item and continue** appears only for
an isolated CSS unit or optional failed asset. It retains independent declarations,
files and saved drafts, and records omissions for review. Retry skipped source
content using **Update from file**. Login failures, unknown server errors and
save conflicts cannot be skipped as if they were harmless content errors.

Image processing has its own progress notice. Original images and native drafts
are usable while WordPress creates the persisted requested image sizes. Each
image resumes from saved core metadata, including after partial completion.
Errors identify a file and missing size; unavailable originals/metadata cannot be
skipped as a single resize. Explicitly skipped sizes remain recorded and can be
retried from the workspace. Background work requires WordPress cron or reopening
the import. It is still real work, not an instant full completion claim.

Repeated imports verify existing attachment file hashes before uploading their
bytes. Conversion shares temporary resource blobs and rewrite-map caches across
pages. Each cached CSS rule holds its own output, avoiding retained copies of
accumulated styles during large whole-site conversions. Capture prefetches at most four public resources where native cURL and the
host configuration allow it; custom HTTP/TLS/proxy handlers keep the normal
WordPress path. Public-URL validation and redirect checks remain enforced.
