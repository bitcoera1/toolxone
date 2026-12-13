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
        this.tagName = String(tagName).toLowerCase();
        this.children = [];
        this.listeners = {};
        this.dataset = {};
        this.className = '';
        this.hidden = false;
        this.disabled = false;
        this.value = '';
        this.textContent = '';
        this.attributes = {};
        this.classList = { add() {}, remove() {}, contains() { return false; } };
    }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.children.push(item); return item; }
    replaceChildren(...items) { this.children = [...items]; this.textContent = ''; }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    click() { this.clicked = true; }
    remove() { this.removed = true; }
    contains(target) { return this.children.includes(target); }
    getContext() { return {}; }
}

function harness(options = {}) {
    let extraOutputBytes = 0;
    let nextUrl = 0;
    const revoked = [];
    let createUrlCalls = 0;
    class TestBlob {
        constructor(parts = [], settings = {}) {
            this.parts = parts;
            this.type = settings.type || '';
            this.size = parts.reduce((sum, part) => sum + (part instanceof TestBlob ? part.size : part.byteLength || part.length || 0), 0);
            if (this.type === 'application/pdf') this.size += extraOutputBytes;
        }
        async arrayBuffer() {
            const chunks = [];
            const collect = async part => {
                if (part instanceof TestBlob) chunks.push(new Uint8Array(await part.arrayBuffer()));
                else if (ArrayBuffer.isView(part)) chunks.push(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
                else if (part instanceof ArrayBuffer) chunks.push(new Uint8Array(part));
                else if (typeof part === 'string') chunks.push(new TextEncoder().encode(part));
            };
            for (const part of this.parts) await collect(part);
            const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
            const result = new Uint8Array(length);
            let offset = 0;
            chunks.forEach(chunk => { result.set(chunk, offset); offset += chunk.length; });
            return result.buffer;
        }
        stream() {
            let bytesPromise;
            let sent = false;
            return { getReader: () => ({
                read: async () => {
                    if (sent) return { done: true };
                    sent = true;
                    bytesPromise ||= this.arrayBuffer();
                    return { done: false, value: new Uint8Array(await bytesPromise) };
                },
                cancel: async () => { sent = true; }
            }) };
        }
    }
    class MockPDFDocument {
        constructor(pages = []) { this.pages = pages; }
        static async load(bytes) {
            const text = new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
            if (options.beforePDFLoad) await options.beforePDFLoad(text);
            if (text === 'ENCRYPTED') throw new Error('Input document is encrypted');
            if (text === 'MALFORMED') throw new Error('Invalid PDF structure');
            if (text.startsWith('SOURCE:')) {
                const count = Number(text.slice(7));
                return new MockPDFDocument(Array.from({ length: count }, (_, index) => `source-page-${index + 1}`));
            }
            try {
                const payload = JSON.parse(text);
                if (Array.isArray(payload.pages)) return new MockPDFDocument(payload.pages);
            } catch (_) { /* The next error represents parser rejection. */ }
            throw new Error('Malformed PDF input');
        }
        static async create() { return new MockPDFDocument(); }
        getPageCount() { return this.pages.length; }
        getPageIndices() { return this.pages.map((_, index) => index); }
        async copyPages(source, indexes) { return indexes.map(index => ({ value: source.pages[index] })); }
        addPage(page) { this.pages.push(page.value); }
        async save() { return new TextEncoder().encode(JSON.stringify({ pages: this.pages })); }
    }

    const elements = new Map();
    for (const match of read('split-pdf.html').matchAll(/\bid="([^"]+)"/g)) elements.set(match[1], new Element());
    const createdElements = [];
    const body = new Element();
    const document = {
        readyState: 'complete',
        body,
        getElementById: id => elements.get(id) || null,
        createElement: tagName => { const element = new Element(tagName); createdElements.push(element); return element; },
        addEventListener() {}
    };
    const listeners = {};
    const urlBlobs = new Map();
    const urls = {
        createObjectURL(blob) {
            createUrlCalls++;
            if (options.failCreateObjectURLAt === createUrlCalls) throw new Error('Synthetic object URL creation failure');
            const url = `blob:split-${++nextUrl}`; urlBlobs.set(url, blob); return url;
        },
        revokeObjectURL(url) { revoked.push(url); }
    };
    const context = {
        document,
        console: { info() {}, warn() {}, error() {} },
        URL: urls,
        Blob: TestBlob,
        TextEncoder,
        TextDecoder,
        setTimeout,
        clearTimeout,
        addEventListener(type, fn) { listeners[type] = fn; },
        PDFLib: { PDFDocument: MockPDFDocument },
        __TOOLXONE_SPLIT_PDF_TEST__: {
            importPDFJS: options.importPDFJS || (async () => { throw new Error('Preview CDN unavailable in isolated test.'); })
        }
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(read('js/pdf/split-pdf-zip.js'), context, { filename: 'js/pdf/split-pdf-zip.js' });
    vm.runInContext(read('js/pdf/split-pdf.js'), context, { filename: 'js/pdf/split-pdf.js' });
    return {
        api: context.ToolXoneSplitPDF,
        context,
        elements,
        createdElements,
        body,
        revoked,
        urlBlobs,
        async file(name = 'sample.pdf', text = 'SOURCE:5', size) {
            const bytes = new TextEncoder().encode(text);
            return { name, size: size === undefined ? bytes.length : size, async arrayBuffer() { return bytes.slice().buffer; } };
        },
        setExtraOutputBytes(value) { extraOutputBytes = value; }
    };
}

function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

async function waitFor(predicate, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(message || 'Timed out waiting for asynchronous test condition.');
}

test('Parses page numbers, inclusive ranges, group order, and source page order', () => {
    const { api } = harness();
    const groups = json(api.parsePageGroups('5, 2-4, 1', 5));
    assert.deepEqual(groups.map(group => group.pages), [[4], [1, 2, 3], [0]]);
    assert.deepEqual(groups.map(group => group.label), ['Page 5', 'Pages 2–4', 'Page 1']);
});

test('Rejects empty, malformed, reversed, duplicate, overlapping, and out-of-range page groups', () => {
    const { api } = harness();
    for (const value of ['', '1,,2', '0', '-2', '4-2', '1-2,2', '3,3', '1,6', 'one']) {
        assert.throws(() => api.parsePageGroups(value, 5), undefined, value || 'empty input');
    }
    assert.throws(() => api.parsePageGroups(Array.from({ length: 21 }, (_, i) => String(i + 1)).join(','), 300), /20 page groups/);
});

test('Validates PDF bytes and supports a single-page PDF', async () => {
    const h = harness();
    assert.equal(await h.api.acceptFile(await h.file('one.pdf', 'SOURCE:1')), true);
    assert.deepEqual(json(h.api.getState()), { fileName: 'one.pdf', pageCount: 1, busy: false, zipBusy: false, outputNames: [], outputBytes: 0 });
    assert.equal(await h.api.extractSelection('1'), true);
    assert.deepEqual(json(h.api.getState().outputNames), ['one-page-1.pdf']);
});

test('Split Every Page creates one verified output for each source page in order', async () => {
    const h = harness();
    await h.api.acceptFile(await h.file('quarterly report.pdf', 'SOURCE:4'));
    assert.equal(await h.api.splitEveryPage(), true);
    assert.deepEqual(json(h.api.getState().outputNames), [
        'quarterly-report-page-1.pdf', 'quarterly-report-page-2.pdf',
        'quarterly-report-page-3.pdf', 'quarterly-report-page-4.pdf'
    ]);
    const rows = h.elements.get('splitPdfOutputList').children;
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map(row => row.children[0].children[0].textContent), json(h.api.getState().outputNames));
});

test('Each selected page or range creates a separate output and preserves entered group order', async () => {
    const h = harness();
    await h.api.acceptFile(await h.file('source.pdf', 'SOURCE:6'));
    assert.equal(await h.api.extractSelection('6, 2-3, 1'), true);
    assert.deepEqual(json(h.api.getState().outputNames), ['source-page-6.pdf', 'source-pages-2-3.pdf', 'source-page-1.pdf']);
    assert.deepEqual(h.elements.get('splitPdfOutputList').children.map(row => row.children[0].children[0].textContent), json(h.api.getState().outputNames));
});

test('Rejects malformed, encrypted, empty, oversized, and over-page-limit documents', async () => {
    const h = harness();
    assert.equal(await h.api.acceptFile(await h.file('broken.pdf', 'MALFORMED')), false);
    assert.match(h.elements.get('splitPdfErrors').textContent, /broken\.pdf/);
    assert.equal(await h.api.acceptFile(await h.file('locked.pdf', 'ENCRYPTED')), false);
    assert.match(h.elements.get('splitPdfErrors').textContent, /encrypted or password-protected/);
    assert.equal(await h.api.acceptFile(await h.file('empty.pdf', '', 0)), false);
    assert.equal(await h.api.acceptFile(await h.file('large.pdf', 'SOURCE:1', 50 * 1024 * 1024 + 1)), false);
    assert.equal(await h.api.acceptFile(await h.file('many-pages.pdf', 'SOURCE:301')), false);
    assert.match(h.elements.get('splitPdfErrors').textContent, /300/);
});

test('A stale validation resolving last cannot replace the most recently selected PDF', async () => {
    const gates = new Map();
    const h = harness({ beforePDFLoad(text) {
        const gate = deferred();
        gates.set(text, gate);
        return gate.promise;
    } });
    const older = h.api.acceptFile(await h.file('older.pdf', 'SOURCE:2'));
    await waitFor(() => gates.has('SOURCE:2'), 'Older PDF validation started.');
    const newer = h.api.acceptFile(await h.file('newer.pdf', 'SOURCE:3'));
    await waitFor(() => gates.has('SOURCE:3'), 'Newer PDF validation started.');
    gates.get('SOURCE:3').resolve();
    assert.equal(await newer, true);
    gates.get('SOURCE:2').resolve();
    assert.equal(await older, false);
    assert.equal(h.api.getState().fileName, 'newer.pdf');
    assert.equal(h.api.getState().pageCount, 3);
});

test('A stale preview rejection cannot cancel a newer preview render', async () => {
    const loads = [];
    const renders = [];
    const pdfjs = {
        GlobalWorkerOptions: {},
        getDocument({ data }) {
            const key = new TextDecoder().decode(data);
            const gate = deferred();
            const loadingTask = { promise: gate.promise, destroy: async () => {} };
            loads.push({ key, gate, loadingTask });
            return loadingTask;
        }
    };
    const h = harness({ importPDFJS: async () => pdfjs });
    assert.equal(await h.api.acceptFile(await h.file('older-preview.pdf', 'SOURCE:2')), true);
    await waitFor(() => loads.length === 1, 'Older preview started.');
    assert.equal(await h.api.acceptFile(await h.file('newer-preview.pdf', 'SOURCE:3')), true);
    await waitFor(() => loads.length === 2, 'Newer preview started.');

    loads[1].gate.resolve({
        async getPage() {
            return {
                getViewport: () => ({ width: 100, height: 140 }),
                render() {
                    const gate = deferred();
                    const task = { promise: gate.promise, cancelled: false, cancel() { this.cancelled = true; } };
                    renders.push({ gate, task });
                    return task;
                },
                cleanup() {}
            };
        }
    });
    await waitFor(() => renders.length === 1, 'Newer preview is rendering.');
    loads[0].gate.reject(new Error('Older preview rejected after the newer render started.'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(renders[0].task.cancelled, false, 'the old operation cannot cancel the newer render task');
    renders[0].gate.resolve();
    await waitFor(() => h.elements.get('splitPdfPreview').children.some(child => child.tagName === 'canvas'), 'Newer preview became visible.');
});

test('Rejects generated outputs exceeding the 200 MiB cap before publishing results', async () => {
    const h = harness();
    await h.api.acceptFile(await h.file('large-output.pdf', 'SOURCE:1'));
    h.setExtraOutputBytes(200 * 1024 * 1024 + 1);
    assert.equal(await h.api.extractSelection('1'), false);
    assert.match(h.elements.get('splitPdfErrors').textContent, /200 MiB output limit/);
    assert.deepEqual(json(h.api.getState().outputNames), []);
});

test('Builds a valid ZIP32 archive with expected filenames, bytes, and CRCs', async () => {
    const h = harness();
    await h.api.acceptFile(await h.file('bundle.pdf', 'SOURCE:3'));
    assert.equal(await h.api.extractSelection('1,3'), true);
    assert.equal(await h.api.createZip(), true);
    assert.match(h.elements.get('splitPdfStatus').textContent, /ZIP archive created/);
    assert.deepEqual(json(h.api.getState().outputNames), ['bundle-page-1.pdf', 'bundle-page-3.pdf']);
    const download = h.createdElements.find(element => element.download === 'bundle-split.zip');
    assert.ok(download && download.clicked, 'temporary ZIP download link was activated');
    const zipBlob = h.urlBlobs.get(download.href);
    const bytes = new Uint8Array(await zipBlob.arrayBuffer());
    let offset = 0;
    const entries = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (view.getUint32(offset, true) === 0x04034B50) {
        const expectedCRC = view.getUint32(offset + 14, true);
        const size = view.getUint32(offset + 18, true);
        const nameLength = view.getUint16(offset + 26, true);
        const extraLength = view.getUint16(offset + 28, true);
        const nameStart = offset + 30;
        const dataStart = nameStart + nameLength + extraLength;
        const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
        const payload = bytes.subarray(dataStart, dataStart + size);
        assert.equal(crc32(payload), expectedCRC, `${name} CRC matches`);
        entries.push([name, json(JSON.parse(new TextDecoder().decode(payload)).pages)]);
        offset = dataStart + size;
    }
    assert.equal(view.getUint32(offset, true), 0x02014B50, `central directory follows entries at ${offset} (0x${view.getUint32(offset, true).toString(16)})`);
    assert.deepEqual(entries, [['bundle-page-1.pdf', ['source-page-1']], ['bundle-page-3.pdf', ['source-page-3']]]);
    assert.equal(view.getUint32(bytes.length - 22, true), 0x06054B50, 'end-of-central-directory record is present');
});

test('ZIP32 size estimate includes both UTF-8 filename fields for every entry', async () => {
    const h = harness();
    const files = [
        { name: 'café.pdf', blob: new h.context.Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }) },
        { name: 'ページ-2.pdf', blob: new h.context.Blob([new Uint8Array([4, 5])], { type: 'application/pdf' }) },
        { name: 'résumé-页.pdf', blob: new h.context.Blob([new Uint8Array([6])], { type: 'application/pdf' }) }
    ];
    const zipApi = h.context.ToolXoneSplitPDFZip;
    const expected = 22 + files.reduce((total, file) => {
        const filenameBytes = new TextEncoder().encode(file.name).length;
        return total + file.blob.size + 76 + (2 * filenameBytes);
    }, 0);
    assert.equal(zipApi.estimateSize(files), expected);

    const archive = await zipApi.create(files);
    assert.equal(archive.size, expected, 'estimate equals the generated ZIP Blob size');
    const bytes = new Uint8Array(await archive.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const names = [];
    let offset = 0;
    while (view.getUint32(offset, true) === 0x04034B50) {
        const nameLength = view.getUint16(offset + 26, true);
        const extraLength = view.getUint16(offset + 28, true);
        const nameStart = offset + 30;
        names.push(new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength)));
        assert.ok(view.getUint16(offset + 6, true) & 0x0800, 'UTF-8 filename flag is present');
        offset = nameStart + nameLength + extraLength + view.getUint32(offset + 18, true);
    }
    assert.deepEqual(names, files.map(file => file.name));
});

test('Reset revokes individual and ZIP URLs and clears the prior session', async () => {
    const h = harness();
    await h.api.acceptFile(await h.file('cleanup.pdf', 'SOURCE:2'));
    await h.api.splitEveryPage();
    await h.api.createZip();
    const createdUrls = ['blob:split-1', 'blob:split-2', 'blob:split-3'];
    assert.equal(h.api.reset(), true);
    assert.deepEqual([...h.revoked].sort(), createdUrls.sort());
    assert.equal(h.api.getState().fileName, null);
    assert.deepEqual(json(h.api.getState().outputNames), []);
});

test('Partial object URL creation failure promptly revokes URLs already created', async () => {
    const h = harness({ failCreateObjectURLAt: 2 });
    await h.api.acceptFile(await h.file('partial-cleanup.pdf', 'SOURCE:2'));
    assert.equal(await h.api.splitEveryPage(), false);
    assert.deepEqual(h.revoked, ['blob:split-1']);
    assert.deepEqual(json(h.api.getState().outputNames), []);
});

test('Split page keeps its required accessible controls and integration scripts', () => {
    const html = read('split-pdf.html');
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(ids.length, new Set(ids).size, 'page element IDs are unique');
    for (const id of ['splitPdfInput', 'splitPdfBrowse', 'splitPdfDrop', 'splitPdfStatus', 'splitPdfPageCount', 'splitPdfSelection', 'splitPdfSplitAll', 'splitPdfExtract', 'splitPdfProgress', 'splitPdfCancel', 'splitPdfZip', 'splitPdfOutputList', 'relatedTools', 'pdfInfo', 'pdfFAQ']) {
        assert.ok(ids.includes(id), `${id} is present`);
    }
    assert.match(html, /aria-live="polite"/);
    assert.match(html, /aria-live="assertive"/);
    assert.match(html, /pdf-lib@1\.17\.1/);
    assert.match(html, /js\/pdf\/split-pdf-zip\.js/);
    assert.match(html, /js\/pdf\/split-pdf\.js/);
});

test('Hero and social metadata use the supplied responsive Split PDF artwork', () => {
    const content = read('js/content/content-data-pdf.js');
    const schema = read('js/seo/schemas/split-pdf-schema.js');
    const css = read('css/tool-hero.css');
    const png = fs.readFileSync(path.join(root, 'images/split-pdf.png'));
    assert.match(content, /src:\s*"images\/split-pdf\.png"/);
    assert.match(content, /alt:\s*"PDF pages separated into individual documents"/);
    assert.match(schema, /image:\s*"https:\/\/www\.toolxone\.com\/images\/split-pdf\.png"/);
    assert.equal((schema.match(/image:\s*"https:\/\/www\.toolxone\.com\/images\/split-pdf\.png"/g) || []).length, 2);
    assert.match(schema, /imageWidth:\s*1536,\s*imageHeight:\s*1024/);
    assert.match(schema, /imageAlt:\s*"PDF pages separated into individual documents"/);
    assert.match(css, /\.tx-tool-hero-preview-image[\s\S]*?width:\s*100%[\s\S]*?height:\s*auto[\s\S]*?object-fit:\s*contain/);
    assert.equal(png.readUInt32BE(0), 0x89504E47, 'the provided asset is a PNG');
    assert.equal(png.readUInt32BE(16), 1536, 'asset width');
    assert.equal(png.readUInt32BE(20), 1024, 'asset height');
});
