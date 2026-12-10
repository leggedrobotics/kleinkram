import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

type PdfjsLibrary = typeof import('pdfjs-dist');
type PdfjsViewer = typeof import('pdfjs-dist/web/pdf_viewer.mjs');

let loading:
    Promise<{ library: PdfjsLibrary; viewer: PdfjsViewer }> | undefined;

/**
 * Loads pdf.js (about 1 MB) the first time a PDF is shown. The viewer module
 * reads the library from `globalThis.pdfjsLib`, so that is set before it is
 * imported.
 */
export const loadPdfjs = (): Promise<{
    library: PdfjsLibrary;
    viewer: PdfjsViewer;
}> => {
    loading ??= (async () => {
        const library = await import('pdfjs-dist');
        library.GlobalWorkerOptions.workerSrc = workerUrl;
        (globalThis as { pdfjsLib?: PdfjsLibrary }).pdfjsLib = library;
        const viewer = await import('pdfjs-dist/web/pdf_viewer.mjs');
        await import('pdfjs-dist/web/pdf_viewer.css');
        return { library, viewer };
    })();
    loading.catch(() => {
        loading = undefined;
    });
    return loading;
};
