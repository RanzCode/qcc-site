// Loads pdf.js on demand (admin pages only). isEvalSupported is turned off
// when documents are opened, as hardening against malicious PDFs.
(function (window) {
    const PDFJS_VERSION = '4.10.38';
    const BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@' + PDFJS_VERSION + '/build/';
    let libPromise = null;

    function loadPdfJs() {
        if (!libPromise) {
            libPromise = import(BASE + 'pdf.min.mjs').then(function (lib) {
                lib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';
                return lib;
            });
        }
        return libPromise;
    }

    async function openPdf(data) {
        const lib = await loadPdfJs();
        return lib.getDocument({ data: data, isEvalSupported: false }).promise;
    }

    window.PdfLoader = { loadPdfJs: loadPdfJs, openPdf: openPdf };
})(window);
