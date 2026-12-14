'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = value => JSON.parse(JSON.stringify(value));

class Element {
    constructor(tagName = 'div') {
        this.tagName = tagName.toLowerCase(); this.children = []; this.listeners = {}; this.dataset = {};
        this.attributes = {}; this.className = ''; this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
        this.hidden = false; this.disabled = false; this.value = ''; this.textContent = '';
    }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.children.push(item); return item; }
    replaceChildren(...items) { this.children = [...items]; }
    replaceWith(item) { this.replacedWith = item; }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    focus() { this.focused = true; }
    contains(target) { return this.children.includes(target); }
    getContext() { return {}; }
}

function harness(options = {}) {
    let urlId = 0;
    const revoked = [];
    class MockPDFDocument {
        constructor(pages = []) { this.pages = pages; }
        static async load(bytes) {
            const value = new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
            if (options.beforeLoad) await options.beforeLoad(value);
            if (value === 'ENCRYPTED') throw new Error('encrypted PDF');
            if (value === 'MALFORMED') throw new Error('Malformed PDF');
            if (value.startsWith('PAGES:')) return new MockPDFDocument(value.slice(6).split('|'));
            throw new Error('Invalid PDF');
        }
        static async create() { return new MockPDFDocument(); }
        getPageCount() { return this.pages.length; }
        async copyPages(source, indexes) {
            if (options.beforeCopy) await options.beforeCopy();
            return indexes.map(index => ({ value: source.pages[index] }));
        }
        addPage(page) { this.pages.push(page.value); }
        async save() { return new TextEncoder().encode(`PAGES:${this.pages.join('|')}`); }
    }
    class MockBlob {
        constructor(parts = [], settings = {}) {
            this.type = settings.type || '';
            this.size = parts.reduce((total, part) => total + (part.byteLength || part.length || 0), 0) +
                (this.type === 'application/pdf' ? options.outputExtraBytes || 0 : 0);
        }
    }
    const elements = new Map([...read('remove-pages-pdf.html').matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
    const listeners = {};
    const document = {
        readyState: 'complete', getElementById: id => elements.get(id) || null, querySelector: () => new Element(), addEventListener() {},
        createElement: tag => new Element(tag), createDocumentFragment: () => new Element('fragment')
    };
    const context = {
        document, console: { info() {}, warn() {}, error() {} }, Blob: MockBlob,
        URL: { createObjectURL() { return `blob:remove-${++urlId}`; }, revokeObjectURL(url) { revoked.push(url); } },
        TextEncoder, TextDecoder, setTimeout, clearTimeout,
        addEventListener(type, fn) { listeners[type] = fn; },
        PDFLib: { PDFDocument: MockPDFDocument },
        __TOOLXONE_REMOVE_PAGES_TEST__: { importPDFJS: async () => { throw new Error('Preview unavailable in isolated test'); } }
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(read('js/pdf/remove-pages-pdf.js'), context, { filename: 'js/pdf/remove-pages-pdf.js' });
    return {
        api: context.ToolXoneRemovePagesPDF, elements, revoked,
        file(name = 'source.pdf', value = 'PAGES:a|b|c', size) {
            const bytes = new TextEncoder().encode(value);
            return { name, type: 'application/pdf', size: size === undefined ? bytes.length : size, async arrayBuffer() { return bytes.slice().buffer; } };
        }
    };
}

test('Parses canonical one-based page selections and rejects invalid/duplicate/full removal', () => {
    const api = harness().api;
    assert.deepEqual(Array.from(api.parsePageSelection('2, 4-5', 6)), [1, 3, 4]);
    for (const value of ['', '1,,2', '0', '4-2', '1-2,2', '6', 'x']) {
        assert.throws(() => api.parsePageSelection(value, 5), undefined, value || 'empty');
    }
});

test('Page exposes unique workflow targets, local processing disclosure, and the approved limits', () => {
    const html = read('remove-pages-pdf.html');
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ['removePagesInput', 'removePagesDrop', 'removePagesRange', 'removePagesSummary', 'removePagesPageGrid', 'removePagesProgress', 'removePagesCancel', 'removePagesResult', 'removePagesDownload']) assert.ok(ids.includes(id), id);
    assert.match(html, /not uploaded to ToolXone/);
    assert.equal(harness().api.limits.maxFileBytes, 50 * 1024 * 1024);
    assert.equal(harness().api.limits.maxPages, 300);
    assert.equal(harness().api.limits.maxOutputBytes, 200 * 1024 * 1024);
});

test('PDF feature-preservation disclosure is present in the article and FAQ', () => {
    const html = read('remove-pages-pdf.html');
    const content = read('js/content/content-data-pdf.js');
    for (const phrase of [
        'Bookmarks and outlines may not be preserved',
        'Interactive forms and their behavior are not guaranteed',
        'Document metadata and attachments may not be retained',
        'Annotations and links may not retain all functionality',
        'digital signatures will no longer be valid'
    ]) {
        assert.ok(html.includes(phrase), `static article is missing: ${phrase}`);
        assert.ok(content.includes(phrase), `registered content is missing: ${phrase}`);
    }
});

test('Validates supported PDF content and reports encrypted, malformed, type and size failures', async () => {
    const h = harness();
    assert.equal(await h.api.acceptFile(h.file('valid.pdf')), true);
    assert.equal(h.api.getState().pageCount, 3);
    assert.equal(await h.api.acceptFile(h.file('locked.pdf', 'ENCRYPTED')), false);
    assert.match(h.elements.get('removePagesError').textContent, /locked\.pdf.*encrypted/i);
    assert.equal(await h.api.acceptFile(h.file('broken.pdf', 'MALFORMED')), false);
    assert.match(h.elements.get('removePagesError').textContent, /broken\.pdf/);
    const notPdf = h.file('notes.txt'); notPdf.type = 'text/plain';
    assert.equal(await h.api.acceptFile(notPdf), false);
    assert.equal(await h.api.acceptFile(h.file('oversized.pdf', 'PAGES:a', 50 * 1024 * 1024 + 1)), false);
    assert.equal(await h.api.acceptFile(h.file('too-many-pages.pdf', `PAGES:${Array.from({ length: 301 }, (_, i) => i).join('|')}`)), false);
    assert.match(h.elements.get('removePagesError').textContent, /300/);
});

test('PDF.js preview failure is nonfatal; numeric page selection and removal remain available', async () => {
    const h = harness();
    assert.equal(await h.api.acceptFile(h.file('preview-fallback.pdf')), true);
    await new Promise(resolve => setImmediate(resolve));
    h.elements.get('removePagesRange').value = '2';
    h.elements.get('removePagesRange').listeners.input();
    assert.equal(h.api.getState().selectedPages.length, 1);
    assert.equal(await h.api.removeSelected(), true);
});

test('Drag-and-drop rejects multiple PDFs instead of silently processing only the first', async () => {
    const h = harness();
    let prevented = false;
    await h.elements.get('removePagesDrop').listeners.drop({
        preventDefault() { prevented = true; },
        dataTransfer: { files: [h.file('one.pdf'), h.file('two.pdf')] }
    });
    assert.equal(prevented, true);
    assert.match(h.elements.get('removePagesError').textContent, /one PDF at a time/);
    assert.equal(h.api.getState().fileName, null);
});

test('Removes selected pages, preserves remaining order, verifies output and downloads safely named result', async () => {
    const h = harness();
    await h.api.acceptFile(h.file('quarterly report!!.pdf', 'PAGES:first|second|third|fourth'));
    h.elements.get('removePagesRange').value = '2, 4';
    assert.deepEqual(Array.from(h.api.parsePageSelection('2, 4', 4)), [1, 3]);
    // Drive the same range-input event used by the page.
    h.elements.get('removePagesRange').listeners.input();
    assert.equal(h.api.getState().remainingPages, 2);
    assert.equal(await h.api.removeSelected(), true);
    assert.equal(h.api.getState().hasOutput, true);
    assert.match(h.elements.get('removePagesDownload').download, /^quarterly-report-pages-removed\.pdf$/);
    assert.equal(h.elements.get('removePagesResult').hidden, false);
    assert.match(h.elements.get('removePagesResultDetails').textContent, /2 pages remaining/);
});

test('Rejects removing every page and preserves the original file state', async () => {
    const h = harness();
    await h.api.acceptFile(h.file('three.pdf'));
    assert.throws(() => h.api.parsePageSelection('1-3', 3), /At least one page/);
    assert.equal(h.api.getState().fileName, 'three.pdf');
    assert.equal(h.api.getState().pageCount, 3);
});

test('Enforces measured generated PDF output size before output reparsing or publication', async () => {
    const h = harness({ outputExtraBytes: 200 * 1024 * 1024 + 1 });
    await h.api.acceptFile(h.file('source.pdf'));
    h.elements.get('removePagesRange').value = '1';
    h.elements.get('removePagesRange').listeners.input();
    assert.equal(await h.api.removeSelected(), false);
    assert.match(h.elements.get('removePagesError').textContent, /200 MiB output limit/);
    assert.equal(h.api.getState().hasOutput, false);
});

test('Cancellation at a safe processing boundary keeps the original PDF and emits no output', async () => {
    let entered;
    let release;
    const copyStarted = new Promise(resolve => { entered = resolve; });
    const copyGate = new Promise(resolve => { release = resolve; });
    const h = harness({ beforeCopy() { entered(); return copyGate; } });
    await h.api.acceptFile(h.file('cancel.pdf'));
    h.elements.get('removePagesRange').value = '1';
    h.elements.get('removePagesRange').listeners.input();
    const processing = h.api.removeSelected();
    await copyStarted;
    assert.equal(h.api.cancel(), true);
    release();
    assert.equal(await processing, false);
    assert.equal(h.api.getState().fileName, 'cancel.pdf');
    assert.equal(h.api.getState().hasOutput, false);
});

test('Clearing and page-unload cleanup revoke generated object URLs', async () => {
    const h = harness();
    await h.api.acceptFile(h.file('source.pdf'));
    h.elements.get('removePagesRange').value = '1';
    h.elements.get('removePagesRange').listeners.input();
    assert.equal(await h.api.removeSelected(), true);
    const state = h.api.getState();
    assert.equal(state.hasOutput, true);
    h.api.clear();
    assert.equal(h.api.getState().hasOutput, false);
    assert.deepEqual(h.revoked, ['blob:remove-1']);
});

test('Stale validation resolving last cannot replace the latest accepted PDF', async () => {
    const gates = new Map();
    const h = harness({ beforeLoad(value) { return new Promise(resolve => gates.set(value, resolve)); } });
    const oldRun = h.api.acceptFile(h.file('old.pdf', 'PAGES:old|old2'));
    while (!gates.has('PAGES:old|old2')) await new Promise(resolve => setImmediate(resolve));
    const newRun = h.api.acceptFile(h.file('new.pdf', 'PAGES:new|new2|new3'));
    while (!gates.has('PAGES:new|new2|new3')) await new Promise(resolve => setImmediate(resolve));
    gates.get('PAGES:new|new2|new3')();
    assert.equal(await newRun, true);
    gates.get('PAGES:old|old2')();
    assert.equal(await oldRun, false);
    assert.equal(h.api.getState().fileName, 'new.pdf');
});

test('Older delayed arrayBuffer validation exits without changing newer selection or UI state', async () => {
    const source = read('js/pdf/remove-pages-pdf.js');
    const readStart = source.indexOf('const buffer = await file.arrayBuffer();');
    const bytesStart = source.indexOf('const bytes = new Uint8Array(buffer);', readStart);
    assert.ok(readStart >= 0 && bytesStart > readStart, 'validation should check freshness immediately after reading bytes');
    const postReadGuard = source.slice(readStart, bytesStart);
    assert.match(postReadGuard, /if\s*\(generation\s*!==\s*state\.validationGeneration\)\s*return false;/);
    assert.doesNotMatch(postReadGuard, /\bparsed\b/, 'the pre-parse stale branch must not access the parsed document');

    const h = harness();
    let resolveOldRead;
    const oldFile = h.file('older.pdf', 'PAGES:old|old2');
    oldFile.arrayBuffer = () => new Promise(resolve => { resolveOldRead = resolve; });

    const oldRun = h.api.acceptFile(oldFile);
    while (!resolveOldRead) await new Promise(resolve => setImmediate(resolve));

    const newFile = h.file('newer.pdf', 'PAGES:new|new2|new3');
    assert.equal(await h.api.acceptFile(newFile), true);
    const currentState = json(h.api.getState());
    const currentStatus = h.elements.get('removePagesStatus').textContent;
    const currentError = h.elements.get('removePagesError').textContent;
    const currentProgress = h.elements.get('removePagesProgressPanel').hidden;
    const currentProgressValue = h.elements.get('removePagesProgress').value;
    const currentSummary = h.elements.get('removePagesSummary').textContent;

    const oldBytes = new TextEncoder().encode('PAGES:old|old2');
    resolveOldRead(oldBytes.buffer.slice(oldBytes.byteOffset, oldBytes.byteOffset + oldBytes.byteLength));
    assert.equal(await oldRun, false);

    assert.deepEqual(json(h.api.getState()), currentState);
    assert.equal(h.elements.get('removePagesStatus').textContent, currentStatus);
    assert.equal(h.elements.get('removePagesError').textContent, currentError);
    assert.equal(h.elements.get('removePagesProgressPanel').hidden, currentProgress);
    assert.equal(h.elements.get('removePagesProgress').value, currentProgressValue);
    assert.equal(h.elements.get('removePagesSummary').textContent, currentSummary);
    assert.equal(h.api.getState().fileName, 'newer.pdf');
    assert.equal(h.api.getState().pageCount, 3);
});
