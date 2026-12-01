(() => {
  "use strict";

  const A = window.LSEAdmin;
  const $ = (selector) => document.querySelector(selector);
  if (!A || !$("#lse-managed")) return;

  let imports = [];
  let next = null;
  let current = null;
  let target = null;
  let loading = false;
  let selectedKey = null;
  let currentTab = "pages";
  let inspectorOpen = false;
  let backgroundDialog = null;
  let metadataContext = null;
  let workerTimer = null;
  let cleanupTimer = null;
  let cleanupBusy = false;
  const fileCleanups = new Map();
  const cleanupNotice = $("#lse-file-cleanup");
  const flowDialog = $("#lse-flow-dialog");
  const captureDialog = $("#lse-capture-dialog");
  const backgroundTask = $("#lse-background-task");
  const backgroundView = $("#lse-background-view");
  const pageDialog = $("#lse-page-dialog");
  const statusLabels = {
    draft: "Draft",
    publish: "Published",
    pending: "Pending review",
    private: "Private",
    trash: "In Trash",
    missing: "Missing",
  };
  const escapeHtml = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  const locked = () => A.busy || loading || !!window.LSECapture?.busy;
  const selectedPage = () =>
    current?.pages.find((page) => page.key === selectedKey);

  function message(text, error = false) {
    const element = $("#lse-manage-message");
    element.textContent = text;
    element.classList.toggle("is-error", error);
    element.setAttribute("role", error ? "alert" : "status");
  }

  function dateLabel(value, unix = false) {
    if (!value) return "—";
    const date = new Date(unix ? value * 1000 : value);
    return Number.isNaN(date.getTime())
      ? "—"
      : date.toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
          year: "numeric",
        });
  }

  function statusChip(page) {
    return (
      '<span class="lse-chip lse-status-' +
      escapeHtml(page.post_status) +
      '">' +
      escapeHtml(
        page.skipped
          ? "Skipped"
          : statusLabels[page.post_status] || page.post_status,
      ) +
      "</span>"
    );
  }

  function syncControls() {
    const disabled = locked();
    for (const element of document.querySelectorAll(
      "#lse-new-import,#lse-import-list,#lse-more-imports,[data-import-id],#lse-choose-file," +
        "#lse-resume-import,#lse-worker-retry,#lse-worker-skip,[data-lse-theme-part]," +
        "#lse-page-search,#lse-page-filter,[data-managed-key],#lse-page-inspector button," +
        "#lse-remove-import,#lse-delete-import,#lse-download,[data-lse-copy-report],#lse-activate,#lse-restore,#lse-page-form input," +
        "#lse-page-save,#lse-page-close,#lse-page-cancel,#lse-flow-close",
    )) {
      element.disabled = disabled;
    }
    $("#lse-progress [data-lse-background]").hidden = !A.busy;
    $("#lse-refresh-import").disabled =
      disabled ||
      (["importing", "finishing"].includes(current?.state) &&
        current?.engine === window.LSE_CONFIG.conversionVersion);
  }

  function setLoading(value) {
    loading = value;
    syncControls();
  }

  function view(mode) {
    $("#lse-managed").dataset.mode = mode;
    $("#lse-choose").hidden = !!current || mode !== "choose";
    $("#lse-project").hidden = !current;
    $("#lse-review").hidden = mode !== "review";
    $("#lse-progress").hidden = mode !== "progress";
    if (mode === "review" || mode === "progress") {
      $("#lse-flow-title").textContent =
        mode === "review"
          ? target
            ? "Review page updates"
            : "Review new import"
          : target
            ? "Updating pages"
            : "Importing website";
      if (backgroundDialog !== flowDialog && !flowDialog.open)
        flowDialog.showModal();
    } else if (flowDialog.open) {
      flowDialog.close();
    }
  }

  function renderBackground() {
    backgroundTask.hidden = !backgroundDialog;
    if (!backgroundDialog) return;
    const capture = backgroundDialog === captureDialog;
    const seed = backgroundTask.querySelector("[data-lse-early-draft]");
    seed.hidden =
      (capture && !window.LSECapture?.streamJob) || !seed.hasAttribute("href");
    const review = !capture && !$("#lse-review").hidden;
    $("#lse-background-status").textContent = (
      capture ? $("#lse-capture-status") : $("#lse-dialog-status")
    ).textContent;
    backgroundView.textContent = review ? "Review pages" : "View progress";
  }
  function clearBackground(dialog) {
    if (backgroundDialog === dialog) backgroundDialog = null;
    renderBackground();
  }
  const watchBackground = new MutationObserver(renderBackground);
  for (const id of ["#lse-capture-status", "#lse-dialog-status", "#lse-review"])
    watchBackground.observe($(id), {
      childList: true,
      subtree: true,
      attributes: id === "#lse-review",
      attributeFilter: id === "#lse-review" ? ["hidden"] : undefined,
    });
  for (const button of document.querySelectorAll("[data-lse-background]"))
    button.addEventListener("click", () => {
      backgroundDialog = button.closest("dialog");
      backgroundDialog.close();
      renderBackground();
      backgroundView.focus();
    });
  backgroundView.addEventListener("click", () => {
    const dialog = backgroundDialog;
    if (!dialog) return;
    clearBackground(dialog);
    dialog.showModal();
  });

  function renderSites() {
    // A saved import may be outside the first page of older import records.
    const listed =
      current && !imports.some((item) => item.id === current.id)
        ? [current, ...imports]
        : imports;
    $("#lse-import-list").innerHTML =
      '<option value="">New import</option>' +
      listed
        .map(
          (item) =>
            '<option value="' +
            escapeHtml(item.id) +
            '">' +
            escapeHtml(item.title) +
            "</option>",
        )
        .join("");
    $("#lse-import-list").value = current?.id || "";
    $("#lse-import-nav").innerHTML = listed
      .map((item) => {
        const count = Array.isArray(item.pages)
          ? item.pages.length
          : item.pages;
        const initials = item.title
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((word) => word[0])
          .join("")
          .toUpperCase();
        return (
          '<button type="button" class="lse-site" data-import-id="' +
          escapeHtml(item.id) +
          '" aria-current="' +
          (item.id === current?.id) +
          '"><span class="lse-site-icon" aria-hidden="true">' +
          escapeHtml(initials) +
          '</span><span class="lse-site-text"><strong>' +
          escapeHtml(item.title) +
          "</strong><small>" +
          count +
          (count === 1 ? " page" : " pages") +
          "</small></span></button>"
        );
      })
      .join("");
    $("#lse-more-imports").hidden = next === null;
    syncControls();
  }

  async function list(more = false) {
    const data = await A.request("imports", { offset: more ? next || 0 : 0 });
    const rows = more ? imports.concat(data.imports) : data.imports;
    imports = [...new Map(rows.map((item) => [item.id, item])).values()];
    next = data.next;
    renderSites();
    if (!more) {
      for (const item of data.cleanups || []) fileCleanups.set(item.id, item);
      renderFileCleanups();
    }
  }

  function renderFileCleanups() {
    cleanupNotice.hidden = !fileCleanups.size;
    cleanupNotice.innerHTML = [...fileCleanups.values()]
      .map((item) => {
        const retry = ["failed", "paused"].includes(item.phase);
        const status =
          item.phase === "done"
            ? "Files deleted " + item.deleted + " · Files kept " + item.kept
            : item.phase === "failed"
              ? "Files remaining " + item.failed
              : item.phase === "paused"
                ? item.error
                : item.phase === "checking"
                  ? "Waiting for WordPress. " +
                    item.checked +
                    " of " +
                    item.total +
                    " files checked."
                  : "Checking files " +
                    item.checked +
                    " of " +
                    item.total +
                    "…";
        return (
          '<div class="lse-actions"><span>' +
          escapeHtml(item.title) +
          " · " +
          escapeHtml(status) +
          "</span>" +
          (retry
            ? '<button type="button" class="button" data-cleanup-id="' +
              escapeHtml(item.id) +
              '">Retry file cleanup</button>'
            : "") +
          "</div>"
        );
      })
      .join("");
    if (!cleanupBusy && cleanupTimer === null) {
      const next = [...fileCleanups.values()].find((item) =>
        ["running", "checking"].includes(item.phase),
      );
      if (next) {
        cleanupTimer = setTimeout(
          () => {
            cleanupTimer = null;
            void cleanImportFiles(next);
          },
          next.phase === "checking" ? 1500 : 250,
        );
      }
    }
  }

  async function cleanImportFiles(item, retry = false) {
    if (cleanupBusy) return;
    cleanupBusy = true;
    const attempts = retry ? 0 : item.attempts || 0;
    try {
      const review =
        item.phase === "checking" || (retry && item.phase === "paused");
      let saved = await A.request(
        review ? "cleanup_import_progress" : "cleanup_import_files",
        { job: item.id, retry, batch: item.smallBatch ? 1 : 8 },
      );
      if (review && retry && saved.phase === "failed") {
        saved = await A.request("cleanup_import_files", {
          job: item.id,
          retry: true,
          batch: 1,
        });
      }
      const progressed =
        saved.checked !== item.checked || saved.total !== item.total;
      const checking =
        saved.phase === "running" &&
        (saved.working || (!review && !progressed));
      fileCleanups.set(item.id, {
        ...saved,
        phase: checking ? "checking" : saved.phase,
        attempts: progressed ? 0 : attempts,
        smallBatch: item.smallBatch,
      });
    } catch (error) {
      const temporary =
        ["AbortError", "TypeError"].includes(error.cause?.name) ||
        [408, 429, 502, 503, 504].includes(error.lseDetails?.httpStatus);
      fileCleanups.set(item.id, {
        ...item,
        phase: temporary && attempts < 3 ? "checking" : "paused",
        attempts: attempts + 1,
        smallBatch: true,
        error: temporary
          ? "WordPress stopped responding. File cleanup progress is saved."
          : error.message,
      });
    } finally {
      cleanupBusy = false;
      renderFileCleanups();
    }
  }

  function renderTabs() {
    for (const tab of document.querySelectorAll(".lse-tab")) {
      const active = tab.dataset.tab === currentTab;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    $("#lse-managed-pages").hidden = currentTab !== "pages";
    $("#lse-import-details").hidden = currentTab !== "details";
  }

  function renderPages() {
    if (!current) return;
    const query = $("#lse-page-search").value.trim().toLocaleLowerCase();
    const filter = $("#lse-page-filter").value;
    const pages = current.pages.filter(
      (page) =>
        (filter === "all" || page.post_status === filter) &&
        (page.current_title + " " + page.slug)
          .toLocaleLowerCase()
          .includes(query),
    );
    if (!pages.some((page) => page.key === selectedKey)) {
      selectedKey = pages[0]?.key || null;
      inspectorOpen = false;
    }
    $("#lse-page-rows").innerHTML = pages.length
      ? pages
          .map(
            (page) =>
              '<button type="button" class="lse-page-row" data-managed-key="' +
              escapeHtml(page.key) +
              '" aria-pressed="' +
              (page.key === selectedKey) +
              '"><span class="lse-page-name">' +
              '<span class="lse-doc-icon" aria-hidden="true"></span><span><strong>' +
              escapeHtml(page.current_title) +
              "</strong><small>" +
              escapeHtml(page.slug ? "/" + page.slug + "/" : "—") +
              "</small></span></span>" +
              statusChip(page) +
              '<span class="lse-row-arrow" aria-hidden="true">›</span></button>',
          )
          .join("")
      : '<p class="lse-empty-list">No pages match these filters.</p>';
    $("#lse-list-footer").textContent =
      pages.length + " of " + current.pages.length + " pages";
    renderInspector();
    syncControls();
  }

  function renderInspector() {
    const page = selectedPage();
    const panel = $("#lse-page-inspector");
    panel.hidden = !page;
    panel.classList.toggle("is-open", inspectorOpen);
    if (!page) return;
    const trashed = page.post_status === "trash";
    const active = !["trash", "missing"].includes(page.post_status);
    let actions = "";
    if (page.can_edit && active) {
      actions =
        '<a class="button button-primary" target="_blank" rel="noopener" href="' +
        escapeHtml(page.edit_url) +
        '">Edit in Elementor <span aria-hidden="true">↗</span></a>' +
        '<a class="button" target="_blank" rel="noopener" href="' +
        escapeHtml(page.preview_url) +
        '">Preview page</a>' +
        (page.template_links || [])
          .map(
            (template) =>
              '<a class="button" target="_blank" rel="noopener" href="' +
              escapeHtml(template.edit_url) +
              '">Edit ' +
              escapeHtml(template.kind) +
              "</a>",
          )
          .join("");
    } else if (page.can_edit && trashed) {
      actions =
        '<button type="button" class="button button-primary" data-operation="untrash">Restore as draft</button>';
    }
    panel.innerHTML =
      '<div class="lse-inspector-body"><div class="lse-inspector-head"><h2>Selected page</h2>' +
      statusChip(page) +
      '<button type="button" class="button lse-subtle lse-icon-button lse-inspector-close" ' +
      'data-operation="close" aria-label="Close page inspector">×</button></div><h3>' +
      escapeHtml(page.current_title) +
      '</h3><p class="lse-inspector-path">' +
      escapeHtml(page.slug ? "/" + page.slug + "/" : "—") +
      "</p>" +
      '<div class="lse-inspector-actions">' +
      actions +
      '</div><dl class="lse-inspector-meta">' +
      "<div><dt>Layout</dt><dd>" +
      (current.layout === "elementor_canvas"
        ? "Elementor Canvas"
        : "Theme header and footer") +
      "</dd></div><div><dt>Last updated</dt><dd>" +
      escapeHtml(dateLabel(page.modified)) +
      '</dd></div></dl></div><div class="lse-inspector-secondary">' +
      (page.can_edit && active
        ? '<button type="button" class="button lse-subtle" data-operation="metadata">Edit page details</button>'
        : "") +
      (page.can_delete && active
        ? '<button type="button" class="button lse-subtle lse-danger" data-operation="trash">Move to Trash</button>'
        : "") +
      (page.can_edit && page.can_restore_refresh && active
        ? '<button type="button" class="button lse-subtle" data-operation="restore_refresh">Restore before last update</button>'
        : "") +
      "</div>";
  }

  function renderDetails() {
    const linked = new Set(
      current.pages.flatMap((page) =>
        (page.template_links || []).map((template) => template.edit_url),
      ),
    );
    const templates = Object.values(current.templates || {}).filter(
      (template) => linked.has(template.edit_url),
    );
    $("#lse-import-summary").innerHTML = [
      ["Imported", dateLabel(current.created, true)],
      ["Pages", current.pages.length],
      [
        "Published",
        current.pages.filter((page) => page.post_status === "publish").length,
      ],
      ["Media files", current.assets.length],
    ]
      .map(
        ([label, value]) =>
          '<div class="lse-detail-pair"><span>' +
          label +
          "</span><strong>" +
          escapeHtml(value) +
          "</strong></div>",
      )
      .join("");
    $("#lse-report").innerHTML =
      current.state !== "ready"
        ? ""
        : templates
            .map(
              (template) =>
                '<p><a href="' +
                escapeHtml(template.edit_url) +
                '">Edit shared ' +
                escapeHtml(template.kind) +
                "</a></p>",
            )
            .join("") +
          window.LSEReports.render([
            ...(current.capture?.warnings || []),
            ...(current.capture?.failed_resources || []).map(
              (resource) =>
                "Could not package " +
                resource.url +
                ": " +
                (resource.error ||
                  (resource.status
                    ? "HTTP " + resource.status
                    : "Unavailable resource")),
            ),
          ]) +
          Object.entries(current.reports || {})
            .map(([key, report]) => {
              const title =
                current.pages.find((page) => page.key === key)?.current_title ||
                key;
              const warnings = report.warnings || [];
              const counts = window.LSEReports.savedWidgetCounts(report);
              return (
                '<details class="lse-report-page"><summary>' +
                escapeHtml(title) +
                "</summary>" +
                (counts ? "<p>" + escapeHtml(counts) + "</p>" : "") +
                window.LSEReports.render(warnings) +
                (report.layout_review?.length
                  ? "<ul>" +
                    report.layout_review
                      .map((finding) => "<li>" + escapeHtml(finding) + "</li>")
                      .join("") +
                    "</ul>"
                  : "") +
                "</details>"
              );
            })
            .join("");
    $("#lse-restore").hidden = !current.activated;
    $("#lse-restoration").textContent = (current.restoration || []).join(" ");
  }

  function renderSavedWork() {
    clearTimeout(workerTimer);
    const checkpoint = current;
    const worker = checkpoint?.background;
    const panel = $("#lse-saved-work");
    const savedDraft = $("#lse-saved-draft");
    const editable = checkpoint?.pages?.find(
      (page) => page.done && !page.skipped && page.edit_url,
    );
    savedDraft.hidden = !editable;
    if (editable) {
      savedDraft.href = editable.edit_url;
      savedDraft.setAttribute(
        "aria-label",
        "Open " + editable.title + " in Elementor",
      );
    } else savedDraft.removeAttribute("href");
    panel.hidden = true;
    $("#lse-resume-import").hidden = true;
    $("#lse-worker-retry").hidden = true;
    $("#lse-worker-skip").hidden = true;
    if (!checkpoint || !["importing", "finishing"].includes(checkpoint.state))
      return;
    const label = $("#lse-saved-status");
    if (worker?.phase) {
      panel.hidden = false;
      if (
        worker.phase === "waiting" &&
        checkpoint.stream &&
        !checkpoint.stream.sealed
      ) {
        label.textContent = "Waiting for the remaining captured pages.";
        $("#lse-resume-import").hidden = window.LSECapture?.busy === true;
        return;
      }
      if (worker.phase === "paused") {
        const issue = worker.error?.error;
        const page = checkpoint.pages.find(
          (page) => page.key === issue?.page_key,
        );
        label.textContent =
          (page ? page.title + " · " : "") +
          (worker.error?.message || "Background import paused.");
        $("#lse-worker-retry").hidden = false;
        $("#lse-worker-skip").hidden = !page;
        $("#lse-worker-skip").textContent =
          issue?.skip?.kind === "css"
            ? "Skip this CSS and continue"
            : "Skip this page and continue";
        return;
      }
      label.textContent =
        worker.position < worker.total
          ? "Background import · " +
            worker.position +
            " of " +
            worker.total +
            " pages processed. You can close this tab."
          : "Background import · Checking shared sections and navigation. You can close this tab.";
      workerTimer = setTimeout(async () => {
        if (current !== checkpoint || A.busy) return;
        try {
          const next = await A.request("background_status", {
            job: checkpoint.id,
          });
          if (current !== checkpoint) return;
          if (["ready", "paused"].includes(next.phase)) {
            current = await A.request("status", { job: checkpoint.id });
            render();
            await list();
          } else {
            checkpoint.background = next;
            renderSavedWork();
          }
        } catch (error) {
          if (current === checkpoint) label.textContent = error.message;
        }
      }, 3000);
      return;
    }
    window.LSERecovery.available(checkpoint.id).then((available) => {
      if (!available || current !== checkpoint) return;
      label.textContent =
        "You can continue with the source saved in this browser.";
      panel.hidden = false;
      $("#lse-resume-import").hidden = false;
    });
  }

  async function decideWorker(decision) {
    if (!current || locked()) return;
    const checkpoint = current;
    setLoading(true);
    try {
      checkpoint.background = await A.request("background_decide", {
        job: checkpoint.id,
        decision,
      });
      renderSavedWork();
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  }

  function render() {
    A.setJob(current);
    renderSavedWork();
    view(current ? "manage" : "choose");
    renderSites();
    if (!current) return;
    $("#lse-project-title").textContent = current.title;
    $("#lse-site-template-links").innerHTML = (
      current.site_template_links || []
    )
      .map(
        (part) =>
          '<a class="button" target="_blank" rel="noopener" href="' +
          escapeHtml(part.edit_url) +
          '">Edit site ' +
          escapeHtml(part.kind) +
          "</a>" +
          (part.assign || part.restore
            ? '<button type="button" class="button" data-lse-theme-part="' +
              escapeHtml(part.kind) +
              '" data-operation="' +
              (part.restore ? "restore" : "assign") +
              '">' +
              (part.restore
                ? "Restore previous " + part.kind
                : "Use " + part.kind + " sitewide") +
              "</button>"
            : ""),
      )
      .join("");
    $("#lse-project-meta").textContent =
      "Imported " +
      dateLabel(current.created, true) +
      " · " +
      current.assets.length +
      (current.assets.length === 1 ? " media file" : " media files");
    $("#lse-page-count").textContent = current.pages.length;
    renderTabs();
    renderPages();
    renderDetails();
    syncControls();
  }

  function clearTarget() {
    target = null;
    $("#lse-layout").disabled = false;
    delete $("#lse-layout").dataset.lseDisabled;
  }

  async function select(id) {
    if (locked()) return;
    A.setJob(current);
    setLoading(true);
    try {
      const data = id ? await A.request("status", { job: id }) : null;
      clearTarget();
      current = data;
      selectedKey = current?.pages[0]?.key || null;
      currentTab = "pages";
      inspectorOpen = false;
      $("#lse-page-search").value = "";
      $("#lse-page-filter").value = "all";
      render();
      message("");
    } catch (error) {
      renderSites();
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  }

  async function remove(imported = current, permanent = false) {
    if (!imported || locked()) return;
    setLoading(true);
    message(
      permanent ? "Deleting import permanently…" : "Moving import to Trash…",
    );
    try {
      const latest = await A.request("status", {
        job: imported.id,
        for_removal: true,
      });
      const result = await A.request("remove_import", {
        job: latest.id,
        expected_stamps: Object.fromEntries(
          latest.pages.map((page) => [page.key, page.current_stamp]),
        ),
        consent: true,
        permanent,
        preserve_dependencies: !permanent,
        background_cleanup: permanent,
        compact: true,
      });
      clearTarget();
      void window.LSERecovery.remove(latest.id);
      current =
        result.state === "removed"
          ? null
          : await A.request("status", { job: imported.id });
      if (!current) imports = imports.filter((item) => item.id !== imported.id);
      selectedKey = current?.pages[0]?.key || null;
      render();
      if (result.file_cleanup) {
        fileCleanups.set(result.id, result.file_cleanup);
        renderFileCleanups();
      }
      const deleted = result.cleanup?.assets_removed?.length || 0;
      const retained = result.cleanup?.assets_kept?.length || 0;
      message(
        result.state === "removed"
          ? permanent
            ? result.file_cleanup
              ? "Import deleted."
              : "Import deleted. " +
                deleted +
                " file(s) deleted." +
                (retained
                  ? " " + retained + " shared or protected file(s) kept."
                  : "")
            : "Import moved to WordPress Trash. Media and the menu were kept for restoration."
          : "Some import items could not be removed. Review the import and try again.",
        result.state !== "removed",
      );
      if (!current && next !== null) await list().catch(() => {});
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  }

  function newImport() {
    if (locked()) return;
    $("#lse-reset").click();
    $("#lse-file").click();
  }

  async function refreshImport() {
    if (!current || locked()) return;
    setLoading(true);
    try {
      $("#lse-reset").click();
      target = await A.request("status", { job: current.id });
      $("#lse-file").click();
      message("");
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  }

  function editMetadata(page) {
    metadataContext = {
      job: current.id,
      key: page.key,
      expected_stamp: page.current_stamp,
    };
    $("#lse-page-title").value = page.current_title;
    $("#lse-page-slug").value = page.slug;
    $("#lse-page-error").hidden = true;
    pageDialog.showModal();
  }

  async function operate(operation, page) {
    if (locked() || !page) return;
    if (operation === "metadata") {
      editMetadata(page);
      return;
    }
    if (
      operation === "trash" &&
      !confirm(
        "Move “" +
          page.current_title +
          "” to WordPress Trash? A published page will disappear from the site.",
      )
    )
      return;
    if (
      operation === "restore_refresh" &&
      !confirm(
        "Restore “" +
          page.current_title +
          "” to its content before the last update?",
      )
    )
      return;
    setLoading(true);
    try {
      current = await A.request(
        operation === "restore_refresh" ? "restore_refresh" : "manage_page",
        {
          job: current.id,
          key: page.key,
          operation,
          expected_stamp: page.current_stamp,
          consent: true,
        },
      );
      render();
      message(
        operation === "trash" ? "Page moved to Trash." : "Page restored.",
      );
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  }

  function review(project) {
    const context = $("#lse-refresh-context");
    context.hidden = !target;
    $("#lse-overwrite-option").hidden = !target;
    $("#lse-overwrite").checked = false;
    $("#lse-import").textContent = target
      ? "Update selected pages"
      : "Import selected pages";
    $("#lse-import-scope").textContent = target
      ? "Selected existing pages are replaced after your confirmation."
      : "New pages are saved as drafts.";
    if (window.LSE_CONFIG.themeBuilder)
      $("#lse-import-scope").textContent +=
        " Source headers and footers go into Theme Builder. If this site already has a sitewide header or footer, the new templates stay with the imported pages.";
    if (!target) return;
    context.textContent =
      "Updating " +
      target.title +
      ". Existing page IDs, addresses and publication status are kept. Pages absent from this file stay unchanged.";
    if (project.input_kind === "html") {
      const label = document.createElement("label");
      const destination = document.createElement("select");
      label.textContent = " Replace this imported page: ";
      for (const page of target.pages.filter(
        (page) => !["trash", "missing"].includes(page.post_status),
      )) {
        const option = document.createElement("option");
        option.value = page.key;
        option.textContent = page.current_title;
        destination.append(option);
      }
      destination.value =
        project.htmlDestination ||
        (target.pages.some(
          (page) =>
            page.key === selectedKey &&
            !["trash", "missing"].includes(page.post_status),
        )
          ? selectedKey
          : destination.options[0]?.value) ||
        "";
      const remap = () => {
        const key = destination.value;
        project.htmlDestination = key;
        project.pages[0].key = key;
        project.site.home_key = key;
        project.site_id = target.site_id || project.site_id;
        document
          .querySelector("[data-page-key]")
          ?.setAttribute("data-page-key", key);
      };
      remap();
      destination.onchange = () => {
        remap();
        review(project);
      };
      label.append(destination);
      context.append(label);
    }
    $("#lse-layout").value = target.layout;
    $("#lse-layout").disabled = true;
    $("#lse-layout").dataset.lseDisabled = "true";
    for (const checkbox of document.querySelectorAll("[data-page-key]")) {
      const page = target.pages.find(
        (page) => page.key === checkbox.dataset.pageKey,
      );
      const valid = page && !["trash", "missing"].includes(page.post_status);
      checkbox.disabled = !valid;
      checkbox.dataset.lseDisabled = String(!valid);
      checkbox.checked =
        !!valid && !page.changed && page.post_status === "draft";
      const cell = checkbox.closest("tr").querySelector("td:last-child");
      cell.textContent = !page
        ? "New page — import separately"
        : !valid
          ? "Restore before refreshing"
          : page.changed || page.post_status !== "draft"
            ? "Edited / " + page.post_status + " — replacement requires consent"
            : "Ready to refresh";
    }
    $("#lse-pages").dispatchEvent(new Event("change"));
  }

  $("#lse-import-list").addEventListener("change", (event) =>
    select(event.target.value),
  );
  $("#lse-import-nav").addEventListener("click", (event) => {
    const button = event.target.closest("[data-import-id]");
    if (button) select(button.dataset.importId);
  });
  $("#lse-new-import").addEventListener("click", newImport);
  $("#lse-choose-file").addEventListener("click", newImport);
  $("#lse-more-imports").addEventListener("click", async () => {
    if (locked()) return;
    setLoading(true);
    try {
      await list(true);
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  });
  $("#lse-remove-import").addEventListener("click", () => remove());
  $("#lse-delete-import").addEventListener("click", () =>
    remove(current, true),
  );
  cleanupNotice.addEventListener("click", (event) => {
    const button = event.target.closest("[data-cleanup-id]");
    if (button)
      void cleanImportFiles(fileCleanups.get(button.dataset.cleanupId), true);
  });
  $("#lse-site-template-links").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-lse-theme-part]");
    if (!button || !current || locked()) return;
    const kind = button.dataset.lseThemePart;
    const operation = button.dataset.operation;
    if (
      !confirm(
        operation === "restore"
          ? "Restore the previous sitewide " + kind + " display conditions?"
          : "Use this imported " +
              kind +
              " across the site? You can restore the previous sitewide assignment here.",
      )
    )
      return;
    setLoading(true);
    try {
      current = await A.request("theme_part", {
        job: current.id,
        kind,
        operation,
        consent: true,
      });
      render();
      message(
        operation === "restore"
          ? "Previous " + kind + " restored."
          : "Imported " + kind + " assigned sitewide.",
      );
    } catch (error) {
      message(error.message, true);
    } finally {
      setLoading(false);
    }
  });
  $("#lse-resume-import").addEventListener("click", async () => {
    if (!current || locked()) return;
    try {
      if (current.stream && !current.stream.sealed)
        await window.LSECapture.resumeStream(current);
      else await A.resumeImport(current.id);
    } catch (error) {
      message(error.message, true);
    }
  });
  $("#lse-worker-retry").addEventListener("click", () => decideWorker("retry"));
  $("#lse-worker-skip").addEventListener("click", () => decideWorker("skip"));
  $("#lse-refresh-import").addEventListener("click", refreshImport);
  $("#lse-page-search").addEventListener("input", renderPages);
  $("#lse-page-filter").addEventListener("change", renderPages);
  $("#lse-page-rows").addEventListener("click", (event) => {
    const row = event.target.closest("[data-managed-key]");
    if (!row || locked()) return;
    selectedKey = row.dataset.managedKey;
    inspectorOpen = true;
    renderPages();
    const close = $(".lse-inspector-close");
    if (close && getComputedStyle(close).display !== "none") close.focus();
    else
      document
        .querySelector('[data-managed-key][aria-pressed="true"]')
        ?.focus();
  });
  $("#lse-page-inspector").addEventListener("click", (event) => {
    if (locked()) {
      event.preventDefault();
      return;
    }
    const button = event.target.closest("[data-operation]");
    if (!button) return;
    if (button.dataset.operation === "close") {
      inspectorOpen = false;
      renderInspector();
      document
        .querySelector('[data-managed-key][aria-pressed="true"]')
        ?.focus();
      return;
    }
    operate(button.dataset.operation, selectedPage());
  });
  $(".lse-tabs").addEventListener("click", (event) => {
    const tab = event.target.closest("[data-tab]");
    if (!tab) return;
    currentTab = tab.dataset.tab;
    renderTabs();
  });
  $(".lse-tabs").addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    currentTab =
      event.key === "Home"
        ? "pages"
        : event.key === "End"
          ? "details"
          : currentTab === "pages"
            ? "details"
            : "pages";
    renderTabs();
    $("#lse-" + currentTab + "-tab").focus();
  });
  $("#lse-flow-close").addEventListener("click", () => {
    if (!locked()) $("#lse-reset").click();
  });
  flowDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!locked()) $("#lse-reset").click();
  });
  for (const id of ["lse-page-close", "lse-page-cancel"]) {
    $("#" + id).addEventListener("click", () => {
      if (!locked()) pageDialog.close();
    });
  }
  pageDialog.addEventListener("cancel", (event) => {
    if (locked()) event.preventDefault();
  });
  $("#lse-page-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (locked() || !metadataContext) return;
    const title = $("#lse-page-title").value.trim();
    const slug = $("#lse-page-slug").value.trim();
    if (!title || !slug) {
      $("#lse-page-error").textContent =
        "A page title and address are required.";
      $("#lse-page-error").hidden = false;
      return;
    }
    setLoading(true);
    try {
      current = await A.request("manage_page", {
        ...metadataContext,
        operation: "metadata",
        title,
        slug,
        consent: true,
      });
      pageDialog.close();
      render();
      message("Page details saved.");
      await list();
    } catch (error) {
      $("#lse-page-error").textContent = error.message;
      $("#lse-page-error").hidden = false;
    } finally {
      setLoading(false);
    }
  });

  document.addEventListener("click", (event) => {
    const menu = $("#lse-import-menu");
    if (
      !event.target.closest("#lse-import-menu") ||
      event.target.closest("#lse-import-menu button")
    )
      menu.open = false;
  });
  window.addEventListener("lse:file-selected", () => {
    review(A.project);
    view("review");
  });
  window.addEventListener("lse:import-started", () => {
    view("progress");
    message("");
  });
  window.addEventListener("lse:busy-changed", syncControls);
  window.addEventListener("lse:choose-reset", () => {
    clearBackground(flowDialog);
    clearTarget();
    render();
    message("");
  });
  window.addEventListener("lse:file-error", () => {
    clearTarget();
    render();
  });
  window.addEventListener("lse:import-saved", async (event) => {
    clearBackground(flowDialog);
    const changedImport = event.detail.id !== current?.id;
    current = event.detail;
    if (changedImport) {
      selectedKey = current.pages[0]?.key || null;
      currentTab = "pages";
      $("#lse-page-search").value = "";
      $("#lse-page-filter").value = "all";
    }
    clearTarget();
    render();
    message("");
    try {
      await list();
    } catch (error) {
      message(error.message, true);
    }
  });
  window.LSEManage = {
    get busy() {
      return loading;
    },
    get target() {
      return target;
    },
    get current() {
      return current;
    },
    review,
    remove,
    continueCapture() {
      flowDialog.close();
      if (backgroundDialog === flowDialog) {
        backgroundDialog = captureDialog;
        renderBackground();
      } else if (!captureDialog.open) captureDialog.showModal();
    },
    scanCompleted() {
      if (backgroundDialog === captureDialog) {
        backgroundDialog = flowDialog;
        renderBackground();
      }
    },
    scanClosed() {
      clearBackground(captureDialog);
    },
    clear: clearTarget,
    async reload() {
      await list();
      if (current) await select(current.id);
    },
  };
  list().catch((error) => message(error.message, true));
})();
