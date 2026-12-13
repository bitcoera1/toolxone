(function (window, document) {
    "use strict";

    const LIMITS = Object.freeze({
        maxFileBytes: 50 * 1024 * 1024,
        maxPages: 300,
        maxGroups: 20,
        maxOutputBytes: 200 * 1024 * 1024,
        previewWidth: 144,
        previewHeight: 184,
        previewPixels: 26496
    });
    const state = {
        file: null,
        bytes: null,
        sourceDocument: null,
        pageCount: 0,
        previewCanvas: null,
        previewToken: 0,
        previewJob: null,
        validationToken: 0,
        validating: false,
        outputs: [],
        urls: new Set(),
        busy: false,
        cancelRequested: false,
        zipBusy: false,
        zipUrl: null
    };
    const ids = ["splitPdfInput", "splitPdfBrowse", "splitPdfDrop", "splitPdfStatus", "splitPdfErrors", "splitPdfFile",
        "splitPdfPreview", "splitPdfPageCount", "splitPdfSelection", "splitPdfSelectionSummary", "splitPdfSplitAll",
        "splitPdfExtract", "splitPdfClear", "splitPdfProcessing", "splitPdfProgress", "splitPdfProgressTitle",
        "splitPdfProgressMessage", "splitPdfCancel", "splitPdfResults", "splitPdfOutputList", "splitPdfZip"];
    const ui = {};
    let initialized = false;
    let pdfJsPromise = null;
    const PDFJS_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.min.mjs";
    const PDFJS_WORKER_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.4.168/pdf.worker.min.mjs";

    function byId(id) { return document.getElementById(id); }
    function formatSize(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    }
    function setStatus(message, kind = "info") {
        if (!ui.status) return;
        ui.status.textContent = message;
        ui.status.dataset.kind = kind;
    }
    function showError(message) {
        if (!ui.errors) return;
        ui.errors.textContent = message;
        ui.errors.hidden = !message;
    }
    function safeError(error) {
        const message = error && error.message ? error.message : String(error || "");
        if (/encrypt|password/i.test(message)) return "This PDF is encrypted or password-protected. The current version cannot process protected PDFs.";
        if (/unsupported|invalid|malformed|parse|xref|endobj/i.test(message)) return "This file is malformed or uses a PDF feature that the current version cannot process.";
        return "ToolXone could not read this PDF. Check that the file is valid and not password-protected.";
    }
    function getPDFDocument() {
        const library = window.PDFLib;
        return library && typeof library.PDFDocument === "function" ? library.PDFDocument : null;
    }
    function baseName(fileName) {
        const withoutExtension = String(fileName || "document").replace(/\.pdf$/i, "");
        const clean = withoutExtension.normalize("NFKD").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
        return clean || "document";
    }
    function disposePreviewJob(job) {
        if (!job) return;
        if (job.renderTask && typeof job.renderTask.cancel === "function") {
            try { job.renderTask.cancel(); } catch (_) { /* Rendering may already be complete. */ }
        }
        if (job.loadingTask && typeof job.loadingTask.destroy === "function") {
            destroyPreviewLoading(job).catch(() => {});
        }
        if (job.canvas) {
            job.canvas.width = 0;
            job.canvas.height = 0;
            job.canvas = null;
        }
    }
    function destroyPreviewLoading(job) {
        if (!job || !job.loadingTask) return Promise.resolve();
        if (!job.destroyPromise) {
            try { job.destroyPromise = Promise.resolve(job.loadingTask.destroy()); }
            catch (error) { job.destroyPromise = Promise.reject(error); }
        }
        return job.destroyPromise;
    }
    function cancelPreview() {
        state.previewToken++;
        const job = state.previewJob;
        state.previewJob = null;
        disposePreviewJob(job);
        if (state.previewCanvas) {
            state.previewCanvas.width = 0;
            state.previewCanvas.height = 0;
            state.previewCanvas = null;
        }
        if (ui.preview) ui.preview.replaceChildren();
    }
    function revokeUrl(url) {
        if (url && state.urls.delete(url)) URL.revokeObjectURL(url);
    }
    function clearOutputs() {
        state.outputs.forEach(item => revokeUrl(item.url));
        state.outputs = [];
        if (state.zipUrl) revokeUrl(state.zipUrl);
        state.zipUrl = null;
        if (ui.outputList) ui.outputList.replaceChildren();
        if (ui.results) ui.results.hidden = true;
    }
    function setBusy(value, title, message, progress = null) {
        state.busy = value;
        if (ui.processing) ui.processing.hidden = !value;
        if (ui.progressTitle && title) ui.progressTitle.textContent = title;
        if (ui.progressMessage && message) ui.progressMessage.textContent = message;
        if (ui.progress) {
            if (progress === null) ui.progress.removeAttribute("value");
            else ui.progress.value = progress;
        }
        if (ui.splitAll) ui.splitAll.disabled = value || state.zipBusy || !state.file;
        if (ui.extract) ui.extract.disabled = value || state.zipBusy || !state.file;
        if (ui.browse) ui.browse.disabled = value || state.zipBusy;
        if (ui.input) ui.input.disabled = value || state.zipBusy;
        if (ui.clear) ui.clear.disabled = value || state.zipBusy || !state.file;
        if (ui.cancel) ui.cancel.hidden = !value;
    }
    function renderFile() {
        if (ui.file) ui.file.textContent = state.file ? `${state.file.name} · ${formatSize(state.file.size)}` : "No PDF selected";
        if (ui.pageCount) ui.pageCount.textContent = state.pageCount ? `${state.pageCount} ${state.pageCount === 1 ? "page" : "pages"}` : "Page count unavailable";
        if (ui.splitAll) ui.splitAll.disabled = state.busy || state.validating || !state.file;
        if (ui.extract) ui.extract.disabled = state.busy || state.validating || !state.file;
        if (ui.clear) ui.clear.disabled = state.busy || state.validating || !state.file;
        if (ui.browse) ui.browse.disabled = state.busy || state.validating;
        if (ui.input) ui.input.disabled = state.busy || state.validating;
    }
    async function loadPDFJS() {
        if (!pdfJsPromise) {
            pdfJsPromise = (async () => {
                const hook = window.__TOOLXONE_SPLIT_PDF_TEST__;
                const pdfjs = hook && typeof hook.importPDFJS === "function" ? await hook.importPDFJS() : await import(PDFJS_URL);
                if (!pdfjs || typeof pdfjs.getDocument !== "function" || !pdfjs.GlobalWorkerOptions) {
                    throw new Error("PDF preview library did not expose the expected APIs.");
                }
                pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
                return pdfjs;
            })();
        }
        return pdfJsPromise;
    }
    async function renderPreview(bytes) {
        const job = { token: ++state.previewToken, loadingTask: null, renderTask: null, canvas: null, destroyPromise: null };
        state.previewJob = job;
        const isCurrent = () => state.previewToken === job.token && state.previewJob === job;
        try {
            const pdfjs = await loadPDFJS();
            if (!isCurrent() || !state.file) { disposePreviewJob(job); return; }
            job.loadingTask = pdfjs.getDocument({ data: bytes.slice() });
            const pdf = await job.loadingTask.promise;
            if (!isCurrent()) { disposePreviewJob(job); return; }
            const page = await pdf.getPage(1);
            if (!isCurrent()) { disposePreviewJob(job); return; }
            const base = page.getViewport({ scale: 1 });
            const scale = Math.min(LIMITS.previewWidth / base.width, LIMITS.previewHeight / base.height,
                Math.sqrt(LIMITS.previewPixels / (base.width * base.height)));
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            const context = canvas.getContext("2d", { alpha: false });
            job.canvas = canvas;
            job.renderTask = page.render({ canvasContext: context, viewport });
            await job.renderTask.promise;
            if (!isCurrent() || !state.file) return;
            ui.preview.replaceChildren(canvas);
            const label = document.createElement("span");
            label.className = "split-pdf-preview-label";
            label.textContent = "First page preview";
            ui.preview.append(label);
            page.cleanup();
            await destroyPreviewLoading(job);
            job.loadingTask = null;
            if (!isCurrent()) { disposePreviewJob(job); return; }
            state.previewCanvas = canvas;
            job.canvas = null;
            state.previewJob = null;
        } catch (_) {
            const current = isCurrent();
            const ownedCanvas = job.canvas;
            disposePreviewJob(job);
            if (state.previewJob === job) state.previewJob = null;
            if (current) {
                if (ui.preview) ui.preview.textContent = "Preview unavailable. Page extraction is still available.";
                if (ownedCanvas && state.previewCanvas === ownedCanvas) {
                    state.previewCanvas.width = 0;
                    state.previewCanvas = null;
                }
            }
        }
    }
    function failValidation(token, file, message, status = message) {
        if (token !== state.validationToken) return false;
        state.validating = false;
        showError(`${file && file.name ? file.name : "Selected file"}: ${message}`);
        setStatus(status, "error");
        renderFile();
        return false;
    }
    async function acceptFile(file) {
        if (!file || state.busy || state.zipBusy) return false;
        const token = ++state.validationToken;
        state.validating = true;
        showError("");
        renderFile();
        setStatus(`Checking ${file.name || "PDF"}…`);
        if (!Number.isFinite(file.size) || file.size <= 0) {
            return failValidation(token, file, "The file is empty or cannot be read.", "Choose a non-empty PDF file.");
        }
        if (file.size > LIMITS.maxFileBytes) {
            return failValidation(token, file, "This file exceeds the 50 MiB source limit.", "The PDF exceeds the source size limit.");
        }
        const PDFDocument = getPDFDocument();
        if (!PDFDocument) {
            return failValidation(token, file, "The PDF processing library did not load. Refresh the page and try again.");
        }
        try {
            const bytes = await file.arrayBuffer();
            if (token !== state.validationToken) return false;
            const parsed = await PDFDocument.load(bytes);
            if (token !== state.validationToken) return false;
            const pageCount = parsed && typeof parsed.getPageCount === "function" ? parsed.getPageCount() : 0;
            if (!pageCount) throw new Error("Invalid PDF: the file contains no readable pages.");
            if (pageCount > LIMITS.maxPages) {
                return failValidation(token, file, `This PDF has ${pageCount} pages; the limit is ${LIMITS.maxPages}.`, "The PDF exceeds the page-count limit.");
            }
            if (token !== state.validationToken) return false;
            cancelPreview();
            clearOutputs();
            state.validating = false;
            state.file = file;
            state.bytes = new Uint8Array(bytes);
            state.sourceDocument = parsed;
            state.pageCount = pageCount;
            renderFile();
            setStatus(`${file.name || "PDF"} is ready. Choose how to split it.`, "success");
            renderPreview(state.bytes);
            return true;
        } catch (error) {
            if (token !== state.validationToken) return false;
            const message = safeError(error);
            return failValidation(token, file, message);
        }
    }
    function parsePageGroups(value, pageCount, maxGroups = LIMITS.maxGroups) {
        const text = String(value == null ? "" : value).trim();
        if (!text) throw new Error("Enter at least one page number or range.");
        const tokens = text.split(",");
        if (tokens.length > maxGroups) throw new Error(`Enter no more than ${maxGroups} page groups.`);
        const seenPages = new Set();
        const groups = tokens.map((raw, index) => {
            const token = raw.trim();
            const match = token.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
            if (!match) throw new Error(`Selection ${index + 1} (“${token}”) is not a page number or ascending range.`);
            const first = Number(match[1]);
            const last = match[2] ? Number(match[2]) : first;
            if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first) {
                throw new Error(`Selection ${index + 1} must use positive page numbers in ascending order.`);
            }
            if (last > pageCount) throw new Error(`Page ${last} is outside this ${pageCount}-page PDF.`);
            const pages = [];
            for (let page = first; page <= last; page++) {
                if (seenPages.has(page)) throw new Error(`Page ${page} is selected more than once or appears in overlapping ranges.`);
                seenPages.add(page);
                pages.push(page - 1);
            }
            return { first, last, pages, label: first === last ? `Page ${first}` : `Pages ${first}–${last}` };
        });
        return groups;
    }
    function outputName(group, index, splitAll) {
        const base = baseName(state.file && state.file.name);
        if (splitAll) return `${base}-page-${index + 1}.pdf`;
        if (group.first === group.last) return `${base}-page-${group.first}.pdf`;
        return `${base}-pages-${group.first}-${group.last}.pdf`;
    }
    function renderSelectionSummary(groups, splitAll = false) {
        if (!ui.summary) return;
        ui.summary.replaceChildren();
        if (!groups || !groups.length) return;
        const heading = document.createElement("strong");
        heading.textContent = `${groups.length} output PDF${groups.length === 1 ? "" : "s"}:`;
        ui.summary.append(heading);
        const list = document.createElement("ul");
        groups.forEach((group, index) => {
            const item = document.createElement("li");
            item.textContent = `${outputName(group, index, splitAll)} · ${group.pages.length} ${group.pages.length === 1 ? "page" : "pages"}`;
            list.append(item);
        });
        ui.summary.append(list);
    }
    function validateOutputGroups(groups) {
        if (!Array.isArray(groups) || !groups.length) throw new Error("Choose at least one page to extract.");
        if (!state.sourceDocument || !state.file) throw new Error("Choose a valid PDF first.");
        return groups;
    }
    async function run(groups, splitAll = false) {
        if (state.busy || state.zipBusy || state.validating) return false;
        const PDFDocument = getPDFDocument();
        if (!PDFDocument) { setStatus("The PDF processing library did not load. Refresh the page and try again.", "error"); return false; }
        try { validateOutputGroups(groups); }
        catch (error) { showError(error.message); setStatus(error.message, "error"); return false; }
        clearOutputs();
        state.cancelRequested = false;
        setBusy(true, "Preparing PDFs", "Starting sequential page extraction.");
        showError("");
        let totalBytes = 0;
        const generated = [];
        try {
            for (let index = 0; index < groups.length; index++) {
                if (state.cancelRequested) throw new Error("Processing cancelled.");
                const group = groups[index];
                setBusy(true, "Creating PDF files", `Creating ${outputName(group, index, splitAll)} (${index + 1} of ${groups.length}).`, Math.floor(index / groups.length * 90));
                const output = await PDFDocument.create();
                const pages = await output.copyPages(state.sourceDocument, group.pages);
                pages.forEach(page => output.addPage(page));
                if (state.cancelRequested) throw new Error("Processing cancelled.");
                const bytes = await output.save();
                const blob = new Blob([bytes], { type: "application/pdf" });
                const nextTotalBytes = totalBytes + blob.size;
                if (nextTotalBytes > LIMITS.maxOutputBytes) throw new Error("Generated PDFs exceed the 200 MiB output limit. Try fewer pages or smaller page groups.");
                const verified = await PDFDocument.load(bytes);
                if (!verified || verified.getPageCount() !== group.pages.length) {
                    throw new Error(`The generated file ${outputName(group, index, splitAll)} failed page-count verification.`);
                }
                totalBytes = nextTotalBytes;
                generated.push({ name: outputName(group, index, splitAll), blob, pageCount: group.pages.length, url: null });
                setBusy(true, "Creating PDF files", `Created ${index + 1} of ${groups.length} PDF files.`, Math.floor((index + 1) / groups.length * 90));
                await new Promise(resolve => window.setTimeout(resolve, 0));
            }
            if (state.cancelRequested) throw new Error("Processing cancelled.");
            state.outputs = generated;
            generated.forEach(item => {
                item.url = URL.createObjectURL(item.blob);
                state.urls.add(item.url);
            });
            renderOutputs();
            setBusy(false);
            setStatus(`${generated.length} PDF file${generated.length === 1 ? "" : "s"} created and verified. Download individual files or create a ZIP archive.`, "success");
            return true;
        } catch (error) {
            setBusy(false);
            clearOutputs();
            const message = error.message === "Processing cancelled." ? "Processing was cancelled. Your source PDF is still selected." : error.message || "The PDF files could not be created.";
            showError(message);
            setStatus(message, error.message === "Processing cancelled." ? "info" : "error");
            return false;
        }
    }
    function renderOutputs() {
        if (!ui.outputList) return;
        ui.outputList.replaceChildren();
        state.outputs.forEach(item => {
            const row = document.createElement("li");
            row.className = "split-pdf-output-item";
            const details = document.createElement("div");
            const name = document.createElement("strong");
            name.textContent = item.name;
            const size = document.createElement("span");
            size.textContent = `${item.pageCount} ${item.pageCount === 1 ? "page" : "pages"} · ${formatSize(item.blob.size)}`;
            details.append(name, size);
            const link = document.createElement("a");
            link.href = item.url;
            link.download = item.name;
            link.className = "split-pdf-button split-pdf-secondary";
            link.textContent = `Download ${item.name}`;
            row.append(details, link);
            ui.outputList.append(row);
        });
        if (ui.results) ui.results.hidden = false;
        if (ui.zip) ui.zip.hidden = false;
    }
    async function createZip() {
        if (state.busy || state.zipBusy || state.validating || !state.outputs.length) return false;
        const zipApi = window.ToolXoneSplitPDFZip;
        if (!zipApi || typeof zipApi.create !== "function" || typeof zipApi.estimateSize !== "function") {
            setStatus("ZIP support is unavailable. Individual PDF downloads are still available.", "error");
            return false;
        }
        const estimatedSize = zipApi.estimateSize(state.outputs.map(item => ({ name: item.name, blob: item.blob })));
        if (estimatedSize > LIMITS.maxOutputBytes) {
            setStatus("The ZIP archive would exceed the 200 MiB output limit. Individual PDF downloads remain available.", "error");
            return false;
        }
        state.zipBusy = true;
        state.cancelRequested = false;
        if (ui.zip) ui.zip.disabled = true;
        setBusy(false);
        if (ui.browse) ui.browse.disabled = true;
        if (ui.input) ui.input.disabled = true;
        if (ui.clear) ui.clear.disabled = true;
        if (ui.splitAll) ui.splitAll.disabled = true;
        if (ui.extract) ui.extract.disabled = true;
        setStatus("Creating ZIP archive…");
        if (ui.processing) ui.processing.hidden = false;
        if (ui.cancel) ui.cancel.hidden = false;
        if (ui.progressTitle) ui.progressTitle.textContent = "Creating ZIP archive";
        try {
            const zip = await zipApi.create(state.outputs.map(item => ({ name: item.name, blob: item.blob })), {
                isCancelled: () => state.cancelRequested,
                onProgress: (index, read, size, count) => {
                    const overall = count ? Math.min(99, Math.floor(((index + (size ? read / size : 1)) / count) * 100)) : 100;
                    if (ui.progress) ui.progress.value = overall;
                    if (ui.progressMessage) ui.progressMessage.textContent = `Checking ZIP entry ${Math.min(index + 1, count)} of ${count}.`;
                }
            });
            if (state.cancelRequested) throw new Error("ZIP creation cancelled.");
            if (zip.size > LIMITS.maxOutputBytes) throw new Error("The ZIP archive exceeds the 200 MiB output limit. Individual PDF downloads remain available.");
            if (state.zipUrl) revokeUrl(state.zipUrl);
            state.zipUrl = URL.createObjectURL(zip);
            state.urls.add(state.zipUrl);
            const anchor = document.createElement("a");
            anchor.href = state.zipUrl;
            anchor.download = `${baseName(state.file.name)}-split.zip`;
            anchor.hidden = true;
            document.body.append(anchor);
            anchor.click();
            anchor.remove();
            setStatus(`ZIP archive created (${formatSize(zip.size)}). Individual PDF downloads remain available.`, "success");
            return true;
        } catch (error) {
            const message = error.message === "ZIP creation cancelled." ? "ZIP creation was cancelled. Individual PDF downloads remain available." : error.message || "The ZIP archive could not be created. Individual PDF downloads remain available.";
            setStatus(message, error.message === "ZIP creation cancelled." ? "info" : "error");
            return false;
        } finally {
            state.zipBusy = false;
            if (ui.zip) ui.zip.disabled = false;
            if (ui.processing) ui.processing.hidden = true;
            if (ui.cancel) ui.cancel.hidden = true;
            renderFile();
        }
    }
    async function splitEveryPage() {
        if (!state.pageCount) return false;
        const groups = Array.from({ length: state.pageCount }, (_, index) => ({ first: index + 1, last: index + 1, pages: [index], label: `Page ${index + 1}` }));
        renderSelectionSummary(groups, true);
        return run(groups, true);
    }
    async function extractSelection(value = ui.selection && ui.selection.value) {
        if (!state.pageCount) { setStatus("Choose a valid PDF first.", "error"); return false; }
        try {
            const groups = parsePageGroups(value, state.pageCount);
            renderSelectionSummary(groups);
            return await run(groups, false);
        } catch (error) {
            showError(error.message);
            setStatus(error.message, "error");
            return false;
        }
    }
    function reset() {
        if (state.busy || state.zipBusy) return false;
        state.validationToken++;
        state.validating = false;
        cancelPreview();
        clearOutputs();
        state.file = null;
        state.bytes = null;
        state.sourceDocument = null;
        state.pageCount = 0;
        state.cancelRequested = false;
        if (ui.selection) ui.selection.value = "";
        if (ui.summary) ui.summary.replaceChildren();
        if (ui.preview) ui.preview.textContent = "A first-page preview will appear here when available.";
        if (ui.input) ui.input.value = "";
        showError("");
        setBusy(false);
        renderFile();
        setStatus("Choose a PDF to begin.");
        return true;
    }
    function cancel() {
        if (!state.busy && !state.zipBusy) return false;
        state.cancelRequested = true;
        setStatus("Cancellation requested. The current safe processing step will finish first.");
        return true;
    }
    function bind() {
        if (initialized) return;
        document.addEventListener("click", event => {
            const button = event.target && event.target.closest ? event.target.closest("[data-hero-action]") : null;
            if (!button) return;
            if (button.dataset.heroAction === "start-calculating") {
                ui.input.click();
            } else if (button.dataset.heroAction === "learn-more") {
                const article = byId("pdfInfo");
                if (article) {
                    article.scrollIntoView({ behavior: "smooth", block: "start" });
                    article.focus({ preventScroll: true });
                }
            }
        });
        ui.input.addEventListener("change", async event => {
            const file = event.target.files && event.target.files[0];
            if (file) await acceptFile(file);
            event.target.value = "";
        });
        ui.browse.addEventListener("click", () => ui.input.click());
        ui.drop.addEventListener("dragover", event => { event.preventDefault(); ui.drop.classList.add("is-dragging"); });
        ui.drop.addEventListener("dragleave", event => { if (!ui.drop.contains(event.relatedTarget)) ui.drop.classList.remove("is-dragging"); });
        ui.drop.addEventListener("drop", async event => {
            event.preventDefault();
            ui.drop.classList.remove("is-dragging");
            const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
            if (file) await acceptFile(file);
        });
        ui.splitAll.addEventListener("click", splitEveryPage);
        ui.extract.addEventListener("click", () => extractSelection());
        ui.clear.addEventListener("click", reset);
        ui.cancel.addEventListener("click", cancel);
        ui.zip.addEventListener("click", createZip);
        ui.selection.addEventListener("input", () => {
            showError("");
            try { renderSelectionSummary(parsePageGroups(ui.selection.value, state.pageCount)); }
            catch (error) { ui.summary.textContent = error.message; }
        });
        window.addEventListener("beforeunload", cleanup);
        initialized = true;
    }
    function init() {
        const propertyNames = {
            splitPdfInput: "input", splitPdfBrowse: "browse", splitPdfDrop: "drop", splitPdfStatus: "status",
            splitPdfErrors: "errors", splitPdfFile: "file", splitPdfPreview: "preview", splitPdfPageCount: "pageCount",
            splitPdfSelection: "selection", splitPdfSelectionSummary: "summary", splitPdfSplitAll: "splitAll",
            splitPdfExtract: "extract", splitPdfClear: "clear", splitPdfProcessing: "processing", splitPdfProgress: "progress",
            splitPdfProgressTitle: "progressTitle", splitPdfProgressMessage: "progressMessage", splitPdfCancel: "cancel",
            splitPdfResults: "results", splitPdfOutputList: "outputList", splitPdfZip: "zip"
        };
        ids.forEach(id => { ui[propertyNames[id]] = byId(id); });
        if (!ui.input || !ui.browse || !ui.drop || !ui.splitAll || !ui.extract || !ui.clear) return;
        bind();
        renderFile();
        if (!getPDFDocument()) setStatus("PDF processing is unavailable because the library did not load. Refresh to try again.", "error");
    }
    function cleanup() {
        state.validationToken++;
        state.validating = false;
        cancelPreview();
        state.urls.forEach(url => URL.revokeObjectURL(url));
        state.urls.clear();
        state.outputs = [];
        state.zipUrl = null;
        state.file = null;
        state.bytes = null;
        state.sourceDocument = null;
        state.pageCount = 0;
    }

    window.ToolXoneSplitPDF = Object.freeze({
        version: "1.0.0", limits: LIMITS, init, acceptFile, parsePageGroups, splitEveryPage, extractSelection,
        createZip, reset, cancel, cleanup,
        getState: () => ({ fileName: state.file && state.file.name, pageCount: state.pageCount, busy: state.busy,
            zipBusy: state.zipBusy, outputNames: state.outputs.map(item => item.name), outputBytes: state.outputs.reduce((sum, item) => sum + item.blob.size, 0) })
    });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})(window, document);
