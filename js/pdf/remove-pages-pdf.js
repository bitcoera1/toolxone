(function (window, document) {
    "use strict";

    const LIMITS = Object.freeze({ maxFileBytes: 50 * 1024 * 1024, maxPages: 300, maxOutputBytes: 200 * 1024 * 1024, previewWidth: 144, previewHeight: 184, previewPixels: 26496 });
    const state = {
        file: null, bytes: null, source: null, pageCount: 0, selected: new Set(), outputBlob: null, outputUrl: null,
        validationGeneration: 0, operationGeneration: 0, previewGeneration: 0, validating: false, busy: false,
        cancelRequested: false, previewTask: null, previewDocument: null, previewObserver: null, previewQueue: Promise.resolve(),
        thumbnailJobs: new Map(), pageNodes: new Map()
    };
    const ids = {
        input: "removePagesInput", browse: "removePagesBrowse", drop: "removePagesDrop", status: "removePagesStatus",
        error: "removePagesError", range: "removePagesRange", summary: "removePagesSummary", apply: "removePagesApply",
        clear: "removePagesClear", progressPanel: "removePagesProgressPanel", progressTitle: "removePagesProgressTitle",
        progressMessage: "removePagesProgressMessage", progress: "removePagesProgress", cancel: "removePagesCancel",
        result: "removePagesResult", resultHeading: "removePagesResultHeading", resultDetails: "removePagesResultDetails",
        download: "removePagesDownload", count: "removePagesCount", grid: "removePagesPageGrid", empty: "removePagesEmpty"
    };
    const ui = {};
    let initialized = false;
    let pdfJsPromise = null;
    const PDFJS_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs";
    const PDFJS_WORKER_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs";
    const byId = id => document.getElementById(id);

    function formatSize(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    }
    function setStatus(text, kind = "info") { if (ui.status) { ui.status.textContent = text; ui.status.dataset.kind = kind; } }
    function showError(text) { if (ui.error) { ui.error.textContent = text || ""; ui.error.hidden = !text; } }
    function safeError(error) {
        const message = error && error.message ? error.message : String(error || "");
        if (/encrypt|password/i.test(message)) return "This PDF is encrypted or password-protected. Protected PDFs are not supported.";
        if (/invalid|malformed|unsupported|xref|endobj|parse/i.test(message)) return "This file is malformed or uses an unsupported PDF feature. Check the file and try another PDF.";
        return "ToolXone could not read this PDF. Check that it is a valid, unprotected PDF and try again.";
    }
    function getPDFDocument() {
        const lib = window.PDFLib;
        return lib && typeof lib.PDFDocument === "function" ? lib.PDFDocument : null;
    }
    function safeBase(name) {
        const value = String(name || "document").replace(/\.pdf$/i, "").normalize("NFKD").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
        return value || "document";
    }
    function parsePageSelection(value, pageCount) {
        if (!Number.isInteger(pageCount) || pageCount < 1) throw new Error("Choose a valid PDF first.");
        const input = String(value == null ? "" : value).trim();
        if (!input) throw new Error("Select at least one page to remove.");
        const selected = new Set();
        for (const [index, raw] of input.split(",").entries()) {
            const token = raw.trim();
            const match = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
            if (!match) throw new Error(`Selection ${index + 1} (“${token}”) is not a page number or inclusive range.`);
            const first = Number(match[1]);
            const last = match[2] ? Number(match[2]) : first;
            if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) throw new Error(`Selection ${index + 1} must use positive page numbers in ascending order.`);
            if (last > pageCount) throw new Error(`Page ${last} is outside this ${pageCount}-page PDF.`);
            for (let page = first; page <= last; page++) {
                if (selected.has(page - 1)) throw new Error(`Page ${page} is selected more than once or appears in overlapping ranges.`);
                selected.add(page - 1);
            }
        }
        if (selected.size >= pageCount) throw new Error("At least one page must remain in the revised PDF.");
        return selected;
    }
    function formatSelection(set) {
        const pages = Array.from(set, index => index + 1).sort((a, b) => a - b);
        const ranges = [];
        for (let i = 0; i < pages.length;) {
            const first = pages[i];
            let last = first;
            while (i + 1 < pages.length && pages[i + 1] === last + 1) { last = pages[++i]; }
            ranges.push(first === last ? String(first) : `${first}-${last}`);
            i++;
        }
        return ranges.join(", ");
    }
    function renderSummary() {
        const removed = state.selected.size;
        const remaining = Math.max(0, state.pageCount - removed);
        if (ui.summary) ui.summary.textContent = state.pageCount
            ? `${removed} ${removed === 1 ? "page" : "pages"} selected for removal; ${remaining} ${remaining === 1 ? "page" : "pages"} will remain.`
            : "No PDF selected.";
        if (ui.count) ui.count.textContent = state.pageCount
            ? `${state.pageCount} total · ${removed} selected · ${remaining} remaining`
            : "No document loaded";
        if (ui.apply) ui.apply.disabled = state.busy || state.validating || !state.source || removed === 0 || remaining < 1;
        if (ui.clear) ui.clear.disabled = state.busy || state.validating || !state.file;
    }
    function updateCard(index) {
        const node = state.pageNodes.get(index);
        if (!node) return;
        const checked = state.selected.has(index);
        node.card.classList.toggle("is-selected", checked);
        node.checkbox.checked = checked;
        node.checkbox.setAttribute("aria-label", `Remove page ${index + 1}`);
    }
    function syncSelection(set, updateRange = true) {
        state.selected = new Set(set);
        state.pageNodes.forEach((_, index) => updateCard(index));
        if (updateRange && ui.range) ui.range.value = formatSelection(state.selected);
        showError("");
        renderSummary();
    }
    function setBusy(value, title, message, progress) {
        state.busy = value;
        if (ui.progressPanel) ui.progressPanel.hidden = !value;
        if (ui.progressTitle && title) ui.progressTitle.textContent = title;
        if (ui.progressMessage && message) ui.progressMessage.textContent = message;
        if (ui.progress) {
            if (progress == null) ui.progress.removeAttribute("value");
            else ui.progress.value = progress;
        }
        if (ui.cancel) ui.cancel.hidden = !value;
        if (ui.input) ui.input.disabled = value || state.validating;
        if (ui.browse) ui.browse.disabled = value || state.validating;
        if (ui.range) ui.range.disabled = value || state.validating;
        renderSummary();
    }
    function stopThumbnailJob(job) {
        if (!job) return;
        if (job.task && typeof job.task.cancel === "function") { try { job.task.cancel(); } catch (_) {} }
        if (job.page && typeof job.page.cleanup === "function") { try { job.page.cleanup(); } catch (_) {} }
        if (job.canvas) { job.canvas.width = 0; job.canvas.height = 0; job.canvas = null; }
    }
    function cancelPreviews(clearGrid = false) {
        state.previewGeneration++;
        if (state.previewObserver) { state.previewObserver.disconnect(); state.previewObserver = null; }
        state.thumbnailJobs.forEach(stopThumbnailJob);
        state.thumbnailJobs.clear();
        if (state.previewTask && typeof state.previewTask.destroy === "function") {
            try { Promise.resolve(state.previewTask.destroy()).catch(() => {}); } catch (_) {}
        }
        state.previewTask = null;
        state.previewDocument = null;
        state.previewQueue = Promise.resolve();
        if (clearGrid && ui.grid) {
            ui.grid.replaceChildren();
            state.pageNodes.clear();
        }
    }
    async function loadPDFJS() {
        if (!pdfJsPromise) {
            pdfJsPromise = (async () => {
                const hook = window.__TOOLXONE_REMOVE_PAGES_TEST__;
                const pdfjs = hook && typeof hook.importPDFJS === "function" ? await hook.importPDFJS() : await import(PDFJS_URL);
                if (!pdfjs || typeof pdfjs.getDocument !== "function" || !pdfjs.GlobalWorkerOptions) throw new Error("PDF preview library did not expose the expected APIs.");
                pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
                return pdfjs;
            })();
        }
        return pdfJsPromise;
    }
    function createPageCard(index) {
        const card = document.createElement("article");
        card.className = "remove-pages-pdf-page-card";
        card.dataset.pageIndex = String(index);
        const placeholder = document.createElement("div");
        placeholder.className = "remove-pages-pdf-thumbnail-placeholder";
        placeholder.textContent = "Preview loads when visible";
        placeholder.setAttribute("aria-hidden", "true");
        const label = document.createElement("label");
        label.className = "remove-pages-pdf-page-label";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.setAttribute("aria-label", `Remove page ${index + 1}`);
        const number = document.createElement("span");
        number.className = "remove-pages-pdf-page-number";
        number.textContent = `Page ${index + 1}`;
        label.append(checkbox, number);
        card.append(placeholder, label);
        checkbox.addEventListener("change", () => {
            const next = new Set(state.selected);
            if (checkbox.checked) next.add(index); else next.delete(index);
            if (next.size >= state.pageCount) {
                checkbox.checked = false;
                showError("At least one page must remain. The final page cannot be selected for removal.");
                return;
            }
            syncSelection(next);
        });
        state.pageNodes.set(index, { card, placeholder, checkbox });
        return card;
    }
    function queueThumbnail(index, generation) {
        if (state.thumbnailJobs.has(index)) return state.thumbnailJobs.get(index).promise;
        const job = { generation, task: null, page: null, canvas: null, promise: null };
        state.thumbnailJobs.set(index, job);
        job.promise = state.previewQueue.then(async () => {
            if (generation !== state.previewGeneration || !state.file) return;
            if (!state.previewDocument) {
                const pdfjs = await loadPDFJS();
                if (generation !== state.previewGeneration || !state.file) return;
                state.previewTask = pdfjs.getDocument({ data: state.bytes.slice() });
                state.previewDocument = await state.previewTask.promise;
            }
            if (generation !== state.previewGeneration) return;
            const page = await state.previewDocument.getPage(index + 1);
            job.page = page;
            if (generation !== state.previewGeneration) { page.cleanup(); return; }
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(LIMITS.previewWidth / base.width, LIMITS.previewHeight / base.height, Math.sqrt(LIMITS.previewPixels / (base.width * base.height)));
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            job.canvas = canvas;
            job.task = page.render({ canvasContext: canvas.getContext("2d", { alpha: false }), viewport });
            await job.task.promise;
            if (generation !== state.previewGeneration || !state.pageNodes.has(index)) { canvas.width = 0; canvas.height = 0; return; }
            const node = state.pageNodes.get(index);
            node.placeholder.replaceWith(canvas);
            page.cleanup();
            job.canvas = null;
        }).catch(error => {
            if (generation === state.previewGeneration) {
                const node = state.pageNodes.get(index);
                if (node) node.placeholder.textContent = "Preview unavailable; page selection still works.";
                if (!state.previewDocument && !state.selected.size) setStatus("PDF validated. Thumbnails are unavailable; use the page numbers or ranges to select pages.", "warning");
            }
            stopThumbnailJob(job);
            if (generation === state.previewGeneration && state.previewTask && !state.previewDocument) {
                const failedTask = state.previewTask;
                state.previewTask = null;
                try { Promise.resolve(failedTask.destroy()).catch(() => {}); } catch (_) {}
            }
            return false;
        }).finally(() => {
            if (state.thumbnailJobs.get(index) === job) state.thumbnailJobs.delete(index);
        });
        state.previewQueue = job.promise.catch(() => {});
        return job.promise;
    }
    function observeThumbnails() {
        const generation = state.previewGeneration;
        if (typeof window.IntersectionObserver === "function") {
            const observer = new window.IntersectionObserver(entries => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const card = entry.target;
                    const index = Number(card.dataset.pageIndex);
                    observer.unobserve(card);
                    queueThumbnail(index, generation);
                }
            }, { root: ui.grid, rootMargin: "180px" });
            state.previewObserver = observer;
            state.pageNodes.forEach(node => observer.observe(node.card));
        } else {
            for (let index = 0; index < Math.min(12, state.pageCount); index++) queueThumbnail(index, generation);
            ui.grid.addEventListener("scroll", () => {
                if (generation !== state.previewGeneration) return;
                const first = Math.max(0, Math.floor(ui.grid.scrollTop / 210) - 2);
                const last = Math.min(state.pageCount, first + 16);
                for (let i = first; i < last; i++) if (!state.thumbnailJobs.has(i) && state.pageNodes.get(i).placeholder.isConnected) queueThumbnail(i, generation);
            }, { passive: true });
        }
    }
    function buildPageGrid() {
        if (!ui.grid) return;
        cancelPreviews(true);
        const fragment = document.createDocumentFragment();
        for (let index = 0; index < state.pageCount; index++) fragment.append(createPageCard(index));
        ui.grid.append(fragment);
        if (ui.empty) ui.empty.hidden = true;
        observeThumbnails();
    }
    function failValidation(generation, file, message) {
        if (generation !== state.validationGeneration) return false;
        state.validating = false;
        if (ui.input) ui.input.disabled = false;
        if (ui.browse) ui.browse.disabled = false;
        showError(`${file && file.name || "Selected file"}: ${message}`);
        setStatus(message, "error");
        renderSummary();
        return false;
    }
    async function acceptFile(file) {
        if (!file || state.busy) return false;
        const generation = ++state.validationGeneration;
        state.validating = true;
        if (ui.input) ui.input.disabled = true;
        if (ui.browse) ui.browse.disabled = true;
        showError("");
        renderSummary();
        setStatus(`Checking ${file.name || "PDF"}…`);
        const extensionOk = /\.pdf$/i.test(file.name || "");
        if (!extensionOk && file.type !== "application/pdf") return failValidation(generation, file, "Choose a PDF file.");
        if (!Number.isFinite(file.size) || file.size <= 0) return failValidation(generation, file, "The file is empty or cannot be read.");
        if (file.size > LIMITS.maxFileBytes) return failValidation(generation, file, "The PDF exceeds the 50 MiB input limit.");
        const PDFDocument = getPDFDocument();
        if (!PDFDocument) return failValidation(generation, file, "The PDF processing library did not load. Refresh the page and try again.");
        try {
            const buffer = await file.arrayBuffer();
            if (generation !== state.validationGeneration) return false;
            const bytes = new Uint8Array(buffer);
            const parsed = await PDFDocument.load(bytes);
            if (generation !== state.validationGeneration) return false;
            const pageCount = parsed.getPageCount();
            if (!Number.isInteger(pageCount) || pageCount < 1) throw new Error("Invalid PDF: the document has no readable pages.");
            if (pageCount > LIMITS.maxPages) return failValidation(generation, file, `This PDF has ${pageCount} pages; the limit is ${LIMITS.maxPages}.`);
            cancelPreviews(true);
            revokeOutput();
            state.file = file;
            state.bytes = bytes;
            state.source = parsed;
            state.pageCount = pageCount;
            state.selected.clear();
            if (ui.range) ui.range.value = "";
            state.validating = false;
            if (ui.input) ui.input.disabled = false;
            if (ui.browse) ui.browse.disabled = false;
            buildPageGrid();
            setStatus(`${file.name} is ready. Choose pages to remove.`, "success");
            renderSummary();
            return true;
        } catch (error) {
            return failValidation(generation, file, safeError(error));
        }
    }
    function revokeOutput() {
        if (state.outputUrl) URL.revokeObjectURL(state.outputUrl);
        state.outputUrl = null;
        state.outputBlob = null;
        if (ui.download) { ui.download.removeAttribute("href"); ui.download.removeAttribute("download"); }
        if (ui.result) ui.result.hidden = true;
    }
    async function removeSelected() {
        if (state.busy || state.validating || !state.source || !state.selected.size || state.selected.size >= state.pageCount) return false;
        const PDFDocument = getPDFDocument();
        if (!PDFDocument) { setStatus("The PDF processing library did not load. Refresh the page and try again.", "error"); return false; }
        const generation = ++state.operationGeneration;
        state.cancelRequested = false;
        setBusy(true, "Preparing revised PDF", "Keeping the remaining pages in their original order.", 5);
        showError("");
        try {
            const keep = [];
            for (let i = 0; i < state.pageCount; i++) if (!state.selected.has(i)) keep.push(i);
            if (!keep.length) throw new Error("At least one page must remain in the revised PDF.");
            if (state.cancelRequested || generation !== state.operationGeneration) throw new Error("Processing cancelled.");
            const output = await PDFDocument.create();
            setBusy(true, "Copying remaining pages", `Copying ${keep.length} pages into a new PDF.`, 35);
            const pages = await output.copyPages(state.source, keep);
            if (state.cancelRequested || generation !== state.operationGeneration) throw new Error("Processing cancelled.");
            pages.forEach(page => output.addPage(page));
            setBusy(true, "Saving revised PDF", "Saving and checking the new document.", 65);
            const bytes = await output.save();
            const blob = new Blob([bytes], { type: "application/pdf" });
            if (blob.size > LIMITS.maxOutputBytes) throw new Error("The revised PDF exceeds the 200 MiB output limit.");
            if (state.cancelRequested || generation !== state.operationGeneration) throw new Error("Processing cancelled.");
            const verified = await PDFDocument.load(bytes);
            if (!verified || verified.getPageCount() !== keep.length) throw new Error("The revised PDF failed page-count verification.");
            if (state.cancelRequested || generation !== state.operationGeneration) throw new Error("Processing cancelled.");
            const nextUrl = URL.createObjectURL(blob);
            revokeOutput();
            state.outputBlob = blob;
            state.outputUrl = nextUrl;
            const outputName = `${safeBase(state.file.name)}-pages-removed.pdf`;
            ui.download.href = state.outputUrl;
            ui.download.download = outputName;
            ui.resultDetails.textContent = `${outputName} · ${formatSize(blob.size)} · ${keep.length} pages remaining`;
            ui.result.hidden = false;
            if (ui.resultHeading) ui.resultHeading.focus({ preventScroll: true });
            setBusy(false);
            setStatus("Revised PDF created and verified. Your original file remains unchanged.", "success");
            return true;
        } catch (error) {
            setBusy(false);
            const message = error.message === "Processing cancelled." ? "Processing was cancelled. Your original PDF and selection remain available." : error.message || "The revised PDF could not be created.";
            showError(message);
            setStatus(message, error.message === "Processing cancelled." ? "info" : "error");
            return false;
        }
    }
    function clear() {
        if (state.busy) return false;
        state.validationGeneration++;
        state.operationGeneration++;
        state.validating = false;
        state.cancelRequested = false;
        cancelPreviews(true);
        revokeOutput();
        state.file = null; state.bytes = null; state.source = null; state.pageCount = 0; state.selected.clear();
        if (ui.input) ui.input.value = "";
        if (ui.range) { ui.range.value = ""; ui.range.disabled = false; }
        if (ui.grid) { const empty = document.createElement("p"); empty.id = "removePagesEmpty"; empty.textContent = "Page thumbnails will appear here after a PDF is loaded."; ui.grid.replaceChildren(empty); ui.empty = empty; }
        showError("");
        setStatus("Choose a PDF to begin.");
        if (ui.count) ui.count.textContent = "No document loaded";
        renderSummary();
        return true;
    }
    function cancel() {
        if (!state.busy) return false;
        state.cancelRequested = true;
        state.operationGeneration++;
        setStatus("Cancellation requested. The current safe processing step will finish first.");
        return true;
    }
    function bind() {
        if (initialized) return;
        document.addEventListener("click", event => {
            const button = event.target && event.target.closest ? event.target.closest("[data-hero-action]") : null;
            if (!button) return;
            if (button.dataset.heroAction === "start-calculating") {
                if (ui.workspace) ui.workspace.scrollIntoView({ behavior: "smooth", block: "start" });
                ui.input.click();
            } else if (button.dataset.heroAction === "learn-more") {
                const article = byId("pdfInfo");
                if (article) { article.scrollIntoView({ behavior: "smooth", block: "start" }); article.focus({ preventScroll: true }); }
            }
        });
        ui.browse.addEventListener("click", () => ui.input.click());
        ui.input.addEventListener("change", async event => { await acceptFile(event.target.files && event.target.files[0]); event.target.value = ""; });
        ui.drop.addEventListener("dragover", event => { event.preventDefault(); ui.drop.classList.add("is-dragging"); });
        ui.drop.addEventListener("dragleave", event => { if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove("is-dragging"); });
        ui.drop.addEventListener("drop", async event => {
            event.preventDefault(); ui.drop.classList.remove("is-dragging");
            const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
            if (files.length > 1) { showError("Select or drop one PDF at a time."); setStatus("Only one PDF can be processed at a time.", "error"); return; }
            if (files[0]) await acceptFile(files[0]);
        });
        ui.range.addEventListener("input", () => {
            try { syncSelection(parsePageSelection(ui.range.value, state.pageCount), false); }
            catch (error) { showError(error.message); renderSummary(); if (ui.apply) ui.apply.disabled = true; }
        });
        ui.apply.addEventListener("click", removeSelected);
        ui.clear.addEventListener("click", clear);
        ui.cancel.addEventListener("click", cancel);
        window.addEventListener("beforeunload", cleanup);
        initialized = true;
    }
    function init() {
        Object.keys(ids).forEach(key => { ui[key] = byId(ids[key]); });
        ui.workspace = document.querySelector(".remove-pages-pdf-workspace");
        if (!ui.input || !ui.grid || !ui.range || !ui.apply) return;
        bind();
        if (!getPDFDocument()) setStatus("PDF processing is unavailable because the library did not load. Refresh to try again.", "error");
    }
    function cleanup() {
        state.validationGeneration++;
        state.operationGeneration++;
        cancelPreviews(true);
        revokeOutput();
        state.file = null; state.bytes = null; state.source = null; state.pageCount = 0; state.selected.clear();
    }
    window.ToolXoneRemovePagesPDF = Object.freeze({
        version: "1.0.0", limits: LIMITS, init, acceptFile, parsePageSelection, removeSelected, clear, cancel, cleanup,
        getState: () => ({ fileName: state.file && state.file.name, pageCount: state.pageCount, selectedPages: Array.from(state.selected).sort((a, b) => a - b), remainingPages: state.pageCount - state.selected.size, busy: state.busy, validating: state.validating, hasOutput: Boolean(state.outputBlob) })
    });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})(window, document);
