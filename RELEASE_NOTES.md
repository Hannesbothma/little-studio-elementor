## LS Elementor 0.12.38

- Show confirmed internal links in the Elementor 3.x editor while an import finishes in the background.

## LS Elementor 0.12.37

- Keep the import screen and saved project titles visible with the Elementor 3.x admin bar.

## LS Elementor 0.12.36

- Read SVG dimensions or a usable viewBox during initial media registration. On single-worker hosts, Elementor can import these images without waiting on a request to its own site.
- Includes the v0.12.35 save, restore, cleanup, link, media and final report fixes.

## LS Elementor 0.12.35

- Verify saved page data, preserve refresh backups until a restore succeeds, and retry cleanup after a database error.
- Preserve published internal links and distinct menu links to sections. Match captured media to its original host and reuse eligible captured files on the WordPress server.
- Reuse responsive layout measurements and process small groups of image sizes between status updates.
- Show the final report after pending navigation writes finish. Report saved-preview layout observations and identify live services that still need testing.

## LS Elementor 0.12.22

- Preserve single-row floated columns as editable Elementor rows and keep the source's responsive stacking breakpoint. This fixes the desktop header and sidebar layout on Quotes to Scrape.

## LS Elementor 0.12.21

- Make the copyable and downloadable import report available once draft saves and image processing finish.
- Record page URLs, WordPress page IDs, missing resources, save diagnostics, source overflow, and floated rows that can stack in Elementor.

## LS Elementor 0.12.20

- Rebuild supported floating WhatsApp links as editable Elementor buttons with their original destination and prefilled message.
- Convert supported Elementor Atomic tabs into native Nested Tabs with independently editable panel content.
- Rebuild matching Elementor Pro header and footer menus against the imported WordPress menu, including submenus.
- Convert supported Elementor grid galleries, icon lists and icon boxes into native widgets. Preserve layout wrappers on the rendered page while hiding redundant builder layers in the editor.
- Restore missing WP-Cron events while a background scan is waiting.

## LS Elementor 0.12.19

Restore click and keyboard navigation for imported Elementor Atomic tabs, including drafts saved by earlier versions.

## LS Elementor 0.12.18

- **Import website** starts an all-pages draft import directly from a URL. **Scan website** lets you choose pages and options.
- When Theme Builder already has a sitewide template, WordPress applies the incoming header and footer to the imported pages. You can expand either template to the entire site and undo the change.
- **Remove import** can permanently delete its pages and unused templates. Shared media stays available to other pages and imports.
- The converter drops more invisible overlays from the Elementor Structure panel.

- Import status checks read image metadata in smaller batches. The copied report also preserves the cause of a request timeout and any saved progress.

## LS Elementor 0.12.17

Use a paired local Chromium worker to prepare URL imports after closing the WordPress tab. Squarespace gallery scaffolding stays out of the editor tree. Supported flat dividers and cart pages use editable widgets. Newsletter forms can use the destination’s configured Mailchimp audience with double opt-in. Repeated report findings now name the affected pages once. Import reports distinguish a WordPress session refusal, an identified hosting challenge and an unidentified HTTP refusal.

## LS Elementor 0.12.16

WordPress restores a missing background job event on the next WP-Cron run, including when the import tab is closed. Builds on the editable page and template changes in 0.12.15.

## LS Elementor 0.12.15

Website captures promote nested source sections into the Elementor Structure panel. Separate header and footer templates share a WordPress menu for recognized Squarespace navigation. Supported SVG icons, hosted video embeds and newsletter forms become editable widgets. Squarespace hero headings retain their responsive fitted size, and social icons can use captured external SVG sprite sheets. Compatible Elementor Pro forms collect submissions locally. The import report identifies empty application pages and source links without local drafts. Large conversions store page styles outside the browser JavaScript heap until needed.

## LS Elementor 0.12.14

Large completed imports release page metadata as their results are checked. The background worker can finish without loading every page's metadata into one PHP request.

## LS Elementor 0.12.13

Give the browser time to respond while calculating the identity of a large captured website before showing page review.

## LS Elementor 0.12.12

Large website captures package and validate media in smaller steps, reuse one URL lookup, and release the preview media after each page. Query URLs that return the exact same HTML as their base page share one draft. The report shows packaging, media rewriting and validation as separate stages.

## LS Elementor 0.12.11

Large scans give the browser time to respond between page layout and stylesheet measurements. Scan and import recovery read or save one batch at a time. The copied report identifies when the importer is saving its browser recovery copy.

## LS Elementor 0.12.10

Use **Scan in background** to crawl a website with WordPress scheduled tasks. Use **Import in background** to let WordPress save the pages once the browser has prepared and uploaded them. You can close the tab after the importer shows the job is queued. Open an interrupted import and choose **Resume import** to recover the source from the same browser.

With Elementor Pro, you can assign an imported header or footer to the entire site and restore the prior display conditions. Basic captured Elementor contact forms are rebuilt as editable Forms. Configure their submission actions in Elementor before publishing.

## LS Elementor 0.12.9

If a scan is interrupted, reopening LS Elementor lets you copy its last recorded stage and resume from the last stored scan batch. Media is decoded as needed to reduce browser memory use on larger scans and imports.

## LS Elementor 0.12.8

Use **Scan website** to fetch a source. If the source serves a maintenance page, the scan stops and explains the problem. **Run in background** keeps the task going in its current tab while you work in a separate WordPress tab. **Remove import** cleans up the pages, templates, menu and exclusive media created by that import.

## LS Elementor 0.12.7

This release improves source capture, editable media, and import recovery. It preserves more lazy images, responsive images, PDF links, image captions, simple self-hosted video settings, and slider framing. Copied reports name the pages, count skipped items, and give clearer server request details.

## LS Elementor 0.12.6

Captured Elementor Pro sliders use native Slides widgets with their source height, photos, captions and booking buttons. Refreshing the importer opens the dashboard directly, including when an earlier import is unfinished.

## LS Elementor 0.12.5

A page that fails conversion after URL capture can now be retried or skipped while the remaining pages continue to import review. The copied report identifies unavailable source pages and pages skipped after conversion errors.

## LS Elementor 0.12.4

Existing sitewide headers and footers no longer stop page imports. LS Elementor keeps conflicting templates separate and uses them on the imported pages. Page-specific save errors now offer **Skip this page and continue**.

## LS Elementor 0.12.3

Paste a website link and review the captured pages in WordPress. Click **Import** to create editable Elementor drafts. **Download JSON** is available on the review screen for a portable copy.

## LS Elementor 0.12.2

When a media batch is refused, LS Elementor checks saved progress and retries files individually. Choose **Skip this file and continue** to finish the remaining uploads. Individual page conversion failures can also be skipped. Use **Copy report** during an import or reopen the import afterward to copy its errors, skipped items and saved progress. If the WordPress session expires, sign back in to resume.

With Elementor Pro, imported sitewide headers and footers use Theme Builder. Converted pages also have fewer redundant containers.

## Website to Elementor JSON

Paste a public website URL to download an Elementor JSON bundle with its
captured pages and packaged media. Import the bundle through Studio to
Elementor to create editable drafts. Recognized page sections appear as
separate top-level blocks in the editor.

The imported website shares one editable header and one editable footer.
When the homepage is included, it supplies the shared designs. Open either
template from the imported website’s **Edit site header** and **Edit site
footer** links. The templates render on the relevant pages and have their own
Elementor editors.

## Conversion and editing improvements

HTML/website JSON conversion now retains font fallbacks, fluid type sizes,
unitless line heights, relative letter spacing, responsive positioning, flex
sizing and percentage image heights. Header/footer actions use editable native
button containers on supported Elementor versions. Source gallery image changes
reach the actual native Image widget, and known script/data media references use
packaged files. Captured analytics and WordPress/Elementor runtime scripts are
excluded. Embedded SVG/font assets are supported. Complex forms/dialogs still
require HTML editing and destination service setup.

Native stacking order preserves text above campaign gradients. Text maximum
width stays editable on the actual text element, including relative units and
the common 1280px desktop layout. Shared-section finishing now checkpoints one
page per request instead of loading a whole group into Elementor's document
cache; this fixes a PHP memory exhaustion found with the local 36-page import.
Responsive overflow controls retain carousel clipping and prevent sideways mobile
scrolling. Edited-page replacement uses an in-plugin confirmation dialog with
the existing explicit consent and server-side change checks.
Source media-query thresholds now drive scoped native size/spacing/layout
defaults. This fixes tablet headers and typography that differed from the source
between Elementor's standard breakpoints; the native controls remain editable.
Shared refreshes update native settings with stable template/element IDs. Gallery
controls created by source scripts keep their styles, and copied HTML roots no
longer receive duplicate padding/borders from their widget wrappers. Desktop Grid
containers that switch to Flex retain responsive direction and wrapping.

Import native Elementor 0.4 page, section, header and footer JSON directly. Select
header.json, content.json and footer.json together to assemble one draft page.
Native containers, installed widget types, seven/eight-character IDs, nested
structure, responsive controls and page settings are retained. Existing Little
Studio JSON/HTML capture and import remain available.

Missing widgets are named before importing. Foreign media IDs are cleared, custom
CSS stays validated, and source global/dynamic references require explicit
mapping. External images are still external unless packaged. HTML placeholders,
empty map addresses and Pro/breakpoint requirements are reported. These imports
are draft pages; no site-wide Theme Builder locations are assigned.

Imported native menu widgets can bind automatically to one destination WordPress
menu, including nested submenus, external booking links and source-link fallbacks
when only some pages are selected. Menu creation resumes after interruption;
changed definitions preserve the prior menu. Actual Pro interactions still need
verification with Elementor Pro.

Update from the WordPress Plugins screen or install the release ZIP. Existing
imported pages can pick up conversion improvements through **Update from file**
in Studio to Elementor.
