(function (window) {
    "use strict";

    // Standalone ZIP32 Store writer for Split PDF. Keeping this separate from
    // PDF to Image avoids coupling either page's engine to the other.
    const encoder = new TextEncoder();
    const ZIP32_MAX = 0xFFFFFFFF;

    function write16(target, offset, value) {
        target[offset] = value & 0xFF;
        target[offset + 1] = (value >>> 8) & 0xFF;
    }

    function write32(target, offset, value) {
        target[offset] = value & 0xFF;
        target[offset + 1] = (value >>> 8) & 0xFF;
        target[offset + 2] = (value >>> 16) & 0xFF;
        target[offset + 3] = (value >>> 24) & 0xFF;
    }

    function appendCRC(crc, bytes) {
        for (let i = 0; i < bytes.length; i++) {
            crc ^= bytes[i];
            for (let bit = 0; bit < 8; bit++) {
                crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
            }
        }
        return crc >>> 0;
    }

    function estimateSize(files) {
        if (!Array.isArray(files) || !files.length) throw new Error("There are no PDF files to add to the ZIP archive.");
        if (files.length > 0xFFFF) throw new Error("The ZIP archive contains too many files.");

        let total = 22; // End-of-central-directory record.
        for (const file of files) {
            if (!file || !(file.blob instanceof Blob) || !Number.isSafeInteger(file.blob.size)) {
                throw new Error("A ZIP entry is not a valid PDF Blob.");
            }
            const name = String(file.name || "").replace(/[\\/]/g, "_");
            if (!name || name === "." || name === "..") throw new Error("A ZIP entry has an invalid filename.");
            const filenameLength = encoder.encode(name).length;
            if (filenameLength > 0xFFFF || file.blob.size > ZIP32_MAX) {
                throw new Error("A ZIP entry exceeds the supported ZIP32 limits.");
            }
            // Each filename is stored once in the local header and once in the central directory.
            total += file.blob.size + 76 + (2 * filenameLength);
            if (!Number.isSafeInteger(total)) throw new Error("The ZIP archive size exceeds the supported range.");
        }
        return total;
    }

    async function checksum(blob, options, entryIndex, totalEntries) {
        let crc = 0xFFFFFFFF;
        let readBytes = 0;
        const reader = typeof blob.stream === "function" ? blob.stream().getReader() : null;
        if (reader) {
            try {
                while (true) {
                    if (options.isCancelled && options.isCancelled()) throw new Error("ZIP creation cancelled.");
                    const part = await reader.read();
                    if (part.done) break;
                    crc = appendCRC(crc, part.value);
                    readBytes += part.value.length;
                    if (options.onProgress) options.onProgress(entryIndex, readBytes, blob.size, totalEntries);
                }
            } catch (error) {
                try { await reader.cancel(); } catch (_) { /* Best-effort stream cleanup. */ }
                throw error;
            }
        } else {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            for (let start = 0; start < bytes.length; start += 1024 * 1024) {
                if (options.isCancelled && options.isCancelled()) throw new Error("ZIP creation cancelled.");
                const part = bytes.subarray(start, Math.min(bytes.length, start + 1024 * 1024));
                crc = appendCRC(crc, part);
                readBytes += part.length;
                if (options.onProgress) options.onProgress(entryIndex, readBytes, blob.size, totalEntries);
                await Promise.resolve();
            }
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    async function create(files, options = {}) {
        if (!Array.isArray(files) || !files.length) throw new Error("There are no PDF files to add to the ZIP archive.");
        if (files.length > 0xFFFF) throw new Error("The ZIP archive contains too many files.");

        const localParts = [];
        const centralParts = [];
        const names = new Set();
        let offset = 0;
        const dosDate = 0x21; // 1980-01-01, the earliest valid DOS ZIP date.

        for (let index = 0; index < files.length; index++) {
            if (options.isCancelled && options.isCancelled()) throw new Error("ZIP creation cancelled.");
            const file = files[index];
            if (!file || !(file.blob instanceof Blob) || !Number.isSafeInteger(file.blob.size)) {
                throw new Error("A ZIP entry is not a valid PDF Blob.");
            }
            const name = String(file.name || "").replace(/[\\/]/g, "_");
            if (!name || name === "." || name === "..") throw new Error("A ZIP entry has an invalid filename.");
            if (names.has(name)) throw new Error("ZIP entry filenames must be unique.");
            names.add(name);
            const filename = encoder.encode(name);
            if (filename.length > 0xFFFF || file.blob.size > ZIP32_MAX) throw new Error("A ZIP entry exceeds the supported ZIP32 limits.");
            const crc = await checksum(file.blob, options, index, files.length);
            const size = file.blob.size;
            const header = new Uint8Array(30 + filename.length);
            write32(header, 0, 0x04034B50);
            write16(header, 4, 20);
            write16(header, 6, 0x0800); // UTF-8 filenames.
            write16(header, 8, 0); // Store without compression; PDFs are already compressed.
            write16(header, 10, 0);
            write16(header, 12, dosDate);
            write32(header, 14, crc);
            write32(header, 18, size);
            write32(header, 22, size);
            write16(header, 26, filename.length);
            write16(header, 28, 0);
            header.set(filename, 30);
            localParts.push(header, file.blob);

            const central = new Uint8Array(46 + filename.length);
            write32(central, 0, 0x02014B50);
            write16(central, 4, 20);
            write16(central, 6, 20);
            write16(central, 8, 0x0800);
            write16(central, 10, 0);
            write16(central, 12, 0);
            write16(central, 14, dosDate);
            write32(central, 16, crc);
            write32(central, 20, size);
            write32(central, 24, size);
            write16(central, 28, filename.length);
            write16(central, 30, 0);
            write16(central, 32, 0);
            write16(central, 34, 0);
            write16(central, 36, 0);
            write32(central, 38, 0);
            write32(central, 42, offset);
            central.set(filename, 46);
            centralParts.push(central);

            offset += header.length + size;
            if (offset > ZIP32_MAX) throw new Error("The ZIP archive exceeds the supported ZIP32 size.");
            if (options.onProgress) options.onProgress(index + 1, size, size, files.length);
            await Promise.resolve();
        }

        const directorySize = centralParts.reduce((total, part) => total + part.length, 0);
        if (offset + directorySize + 22 > ZIP32_MAX) throw new Error("The ZIP archive exceeds the supported ZIP32 size.");
        const end = new Uint8Array(22);
        write32(end, 0, 0x06054B50);
        write16(end, 4, 0);
        write16(end, 6, 0);
        write16(end, 8, files.length);
        write16(end, 10, files.length);
        write32(end, 12, directorySize);
        write32(end, 16, offset);
        write16(end, 20, 0);
        return new Blob([...localParts, ...centralParts, end], { type: "application/zip" });
    }

    window.ToolXoneSplitPDFZip = Object.freeze({ create, estimateSize, zip32Max: ZIP32_MAX });
})(window);
