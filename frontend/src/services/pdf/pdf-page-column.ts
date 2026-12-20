import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs';
import type { loadPdfjs } from './load-pdfjs';

type Pdfjs = Awaited<ReturnType<typeof loadPdfjs>>;

/** A fixed scale, or one fitted to the space the column has. */
export type PdfScale = 'auto' | 'page-width' | 'page-fit' | number;

/** The part of the column the reader sees, in viewport coordinates. */
export interface VisibleArea {
    top: number;
    bottom: number;
}

export interface PdfPageColumnOptions {
    /** Where the pages go; it takes the column's width. */
    container: HTMLDivElement;
    /** What the reader sees of the column; it moves as the page scrolls. */
    visibleArea: () => VisibleArea;
    /** Scrolls whatever scrolls the column by this many pixels. */
    scrollBy: (pixels: number) => void;
    onPageChange: (page: number) => void;
    onScaleChange: (scale: number) => void;
}

/** Marks a page that could not be loaded or drawn; the viewer styles it. */
export const FAILED_PAGE_CLASS = 'pdf-page--failed';

/**
 * How far below the top of its page a link destination lies, in pixels.
 * Destinations without a vertical position point at the page's top.
 */
function destinationTop(view: PDFPageView, destination: unknown[]): number {
    const kind = (destination[1] as { name?: string } | undefined)?.name;
    // [page, kind, ...positions]; where the top is depends on the kind.
    const topIndex: Partial<Record<string, number>> = {
        XYZ: 3,
        FitH: 2,
        FitBH: 2,
        FitR: 5,
    };
    const index = kind === undefined ? undefined : topIndex[kind];
    const top = index === undefined ? undefined : destination[index];
    if (typeof top !== 'number') return 0;
    const viewport = view.viewport as {
        convertToViewportPoint: (x: number, y: number) => number[];
    };
    const [, y] = viewport.convertToViewportPoint(0, top);
    return Math.max(0, y ?? 0);
}

/** pdf.js `auto` fits the width, but no larger than this. */
const MAX_AUTO_SCALE = 1.25;
/** Drawn pages beyond this give their canvases back, the oldest first. */
const MAX_DRAWN_PAGES = 12;
/** Space around a page, from the page margin in the viewer's styles. */
const PAGE_SPACING = 24;

/**
 * Lays out every page of a PDF as a block in the document's flow, so the
 * page around it scrolls through the PDF. A page is only drawn once it is
 * near the screen, so a long PDF costs no more than its visible pages.
 */
export class PdfPageColumn {
    readonly pageCount: number;

    readonly #pdfjs: Pdfjs;
    readonly #pdf: PDFDocumentProxy;
    readonly #options: PdfPageColumnOptions;
    readonly #views: PDFPageView[] = [];
    readonly #near = new Set<PDFPageView>();
    /** Drawn pages, the least recently drawn first. */
    #drawn: PDFPageView[] = [];
    #observer: IntersectionObserver | undefined;
    #firstPage: PDFPageProxy;
    #scale = 1;
    #page = 1;
    #destroyed = false;
    /** A link target still to be scrolled to once its page has text. */
    #pendingLink: { page: number; destination: unknown[] } | undefined;
    /** Counts page choices; one that waits for its page yields to a later one. */
    #navigation = 0;

    private constructor(
        pdfjs: Pdfjs,
        pdf: PDFDocumentProxy,
        firstPage: PDFPageProxy,
        options: PdfPageColumnOptions,
    ) {
        this.#pdfjs = pdfjs;
        this.#pdf = pdf;
        this.#firstPage = firstPage;
        this.#options = options;
        this.pageCount = pdf.numPages;

        const eventBus = new pdfjs.viewer.EventBus();
        // After following a link, the link service focuses the target
        // page's text layer for screen readers, and the browser scrolls the
        // focused layer into view; the link's position is applied again
        // once that has happened.
        eventBus.on('textlayerrendered', (event: { pageNumber: number }) => {
            const pending = this.#pendingLink;
            if (pending?.page !== event.pageNumber) return;
            this.#pendingLink = undefined;
            const navigation = this.#navigation;
            requestAnimationFrame(() => {
                if (!this.#destroyed && navigation === this.#navigation)
                    this.#goTo(pending.page, pending.destination, navigation);
            });
        });
        const linkService = new pdfjs.viewer.PDFLinkService({
            eventBus,
            externalLinkTarget: pdfjs.viewer.LinkTarget.BLANK,
            externalLinkRel: 'noopener noreferrer nofollow',
        });
        const currentPage = (): number => this.#page;
        const goToPage = (page: number, destination?: unknown[]): void => {
            this.goToPage(page, destination);
        };
        // Links inside the PDF jump to pages of this column.
        linkService.setViewer({
            get pagesCount() {
                return pdf.numPages;
            },
            get currentPageNumber() {
                return currentPage();
            },
            set currentPageNumber(value: number) {
                goToPage(value);
            },
            pagesRotation: 0,
            isInPresentationMode: false,
            scrollPageIntoView: ({
                pageNumber,
                destArray,
            }: {
                pageNumber: number;
                destArray?: unknown[];
            }) => {
                goToPage(pageNumber, destArray);
            },
        });
        linkService.setDocument(pdf);
        const l10n = new pdfjs.viewer.GenericL10n(undefined);
        const layerProperties = {
            annotationEditorUIManager: null,
            annotationStorage: pdf.annotationStorage,
            downloadManager: null,
            enableScripting: false,
            fieldObjectsPromise: null,
            findController: null,
            hasJSActionsPromise: null,
            linkService,
        };
        // Every page takes the size of the first until its own is loaded.
        const defaultViewport = firstPage.getViewport({
            scale: pdfjs.library.PixelsPerInch.PDF_TO_CSS_UNITS,
        });
        for (let id = 1; id <= pdf.numPages; id++) {
            this.#views.push(
                new pdfjs.viewer.PDFPageView({
                    container: options.container,
                    id,
                    defaultViewport,
                    eventBus,
                    l10n,
                    layerProperties,
                    annotationMode: pdfjs.library.AnnotationMode.ENABLE,
                    // The detail canvas needs the rendering queue of a
                    // full PDFViewer.
                    enableDetailCanvas: false,
                }),
            );
        }
        this.#views[0]?.setPdfPage(firstPage);
        this.observe(null);
    }

    static async create(
        pdfjs: Pdfjs,
        pdf: PDFDocumentProxy,
        options: PdfPageColumnOptions,
    ): Promise<PdfPageColumn> {
        const firstPage = await pdf.getPage(1);
        return new PdfPageColumn(pdfjs, pdf, firstPage, options);
    }

    get page(): number {
        return this.#page;
    }

    get scale(): number {
        return this.#scale;
    }

    /**
     * Watches which pages come near the screen. `root` is the element that
     * scrolls the column, or null when the document does; pages are drawn
     * one screen ahead of the reader in both directions.
     */
    observe(root: Element | null): void {
        this.#observer?.disconnect();
        this.#near.clear();
        this.#observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    const view = this.#views.find(
                        (candidate) => candidate.div === entry.target,
                    );
                    if (!view) continue;
                    if (entry.isIntersecting) {
                        this.#near.add(view);
                        void this.#draw(view);
                    } else this.#near.delete(view);
                }
                this.updatePage();
            },
            { root, rootMargin: '100% 0px' },
        );
        for (const view of this.#views) this.#observer.observe(view.div);
    }

    /** The numeric scale `value` stands for at the column's current size. */
    resolveScale(value: PdfScale): number {
        if (typeof value === 'number') return value;
        const cssUnits = this.#pdfjs.library.PixelsPerInch.PDF_TO_CSS_UNITS;
        const current = this.#views[this.#page - 1]?.pdfPage as
            PDFPageProxy | null | undefined;
        const { width, height } = (current ?? this.#firstPage).getViewport({
            scale: cssUnits,
        });
        const widthScale =
            (this.#options.container.clientWidth - PAGE_SPACING) / width;
        const area = this.#options.visibleArea();
        const heightScale = (area.bottom - area.top - PAGE_SPACING) / height;
        const fitScale = Math.min(widthScale, heightScale);
        if (value === 'page-width') return widthScale;
        if (value === 'page-fit') return fitScale;
        return Math.min(MAX_AUTO_SCALE, width > height ? fitScale : widthScale);
    }

    /**
     * Resizes every page to `value` and redraws the ones near the screen,
     * keeping the reader at the same spot of the same page.
     */
    setScale(value: PdfScale): void {
        const scale = Math.max(0.1, this.resolveScale(value));
        if (Math.abs(scale - this.#scale) < 0.001) return;
        const anchor = this.#views[this.#page - 1];
        const area = this.#options.visibleArea();
        const before = anchor?.div.getBoundingClientRect();
        // Inside the PDF the reader stays at the same spot of the current
        // page; above it, the start of the PDF stays where it is.
        const inside = before !== undefined && before.top < area.top;
        const offset = inside ? (area.top - before.top) / before.height : 0;
        const target = inside || !before ? area.top : before.top;

        this.#scale = scale;
        for (const view of this.#views) view.update({ scale });
        // Pages away from the screen are drawn again once they come near.
        for (const view of this.#drawn) if (!this.#near.has(view)) view.reset();
        this.#drawn = this.#drawn.filter((view) => this.#near.has(view));
        for (const view of this.#near) void this.#draw(view);

        if (anchor) {
            const after = anchor.div.getBoundingClientRect();
            this.#options.scrollBy(after.top + offset * after.height - target);
        }
        this.#options.onScaleChange(scale);
    }

    /**
     * Scrolls so that page `pageNumber` starts at the top of what is seen,
     * or, for a link `destination` with a position, that position. The
     * reader's zoom stays; a zoom in the destination is not applied.
     */
    goToPage(pageNumber: number, destination?: unknown[]): void {
        this.#navigation++;
        this.#pendingLink = undefined;
        this.#goTo(pageNumber, destination, this.#navigation);
    }

    #goTo(
        pageNumber: number,
        destination: unknown[] | undefined,
        navigation: number,
    ): void {
        const view = this.#views[pageNumber - 1];
        if (!view) return;
        if (destination && !view.pdfPage) {
            // The position is measured on the page's own size, which the
            // first page's size only stands in for until it is loaded.
            void this.#pdf
                .getPage(pageNumber)
                .then((pdfPage) => {
                    if (this.#destroyed) return;
                    if (!view.pdfPage) view.setPdfPage(pdfPage);
                    if (navigation === this.#navigation)
                        this.#goTo(pageNumber, destination, navigation);
                })
                .catch(() => {
                    if (!this.#destroyed && navigation === this.#navigation)
                        this.#goTo(pageNumber, undefined, navigation);
                });
            return;
        }
        const { RenderingStates } = this.#pdfjs.viewer;
        this.#pendingLink =
            destination && view.renderingState !== RenderingStates.FINISHED
                ? { page: pageNumber, destination }
                : undefined;
        const { top } = view.div.getBoundingClientRect();
        const offset = destination ? destinationTop(view, destination) : 0;
        this.#options.scrollBy(top + offset - this.#options.visibleArea().top);
    }

    /** Takes the page that fills the largest part of the screen as current. */
    updatePage(): void {
        const area = this.#options.visibleArea();
        let best: PDFPageView | undefined;
        let bestShown = 0;
        for (const view of this.#near) {
            const rect = view.div.getBoundingClientRect();
            const shown =
                Math.min(rect.bottom, area.bottom) -
                Math.max(rect.top, area.top);
            if (shown > bestShown) {
                best = view;
                bestShown = shown;
            }
        }
        const page = best ? this.#views.indexOf(best) + 1 : this.#page;
        if (page !== this.#page) {
            this.#page = page;
            this.#options.onPageChange(page);
        }
    }

    destroy(): void {
        this.#destroyed = true;
        this.#observer?.disconnect();
        for (const view of this.#views) {
            view.destroy();
            view.div.remove();
        }
        this.#views.length = 0;
        this.#near.clear();
        this.#drawn = [];
    }

    async #draw(view: PDFPageView): Promise<void> {
        const { RenderingStates } = this.#pdfjs.viewer;
        if (view.renderingState !== RenderingStates.INITIAL) return;
        try {
            if (!view.pdfPage) {
                const pdfPage = await this.#pdf.getPage(
                    this.#views.indexOf(view) + 1,
                );
                if (this.#destroyed || view.pdfPage) return;
                view.setPdfPage(pdfPage);
                if (view.renderingState !== RenderingStates.INITIAL) return;
            }
            this.#drawn = this.#drawn.filter((drawn) => drawn !== view);
            this.#drawn.push(view);
            this.#release();
            await view.draw();
            view.div.classList.remove(FAILED_PAGE_CLASS);
        } catch (error: unknown) {
            // A page whose drawing is cancelled by a reset is drawn again
            // when it comes near the screen.
            if (
                this.#destroyed ||
                error instanceof this.#pdfjs.library.RenderingCancelledException
            )
                return;
            // pdf.js keeps a page that failed to load as failed for the rest
            // of the document, so the page tells the reader to reload.
            view.div.classList.add(FAILED_PAGE_CLASS);
            this.#drawn = this.#drawn.filter((drawn) => drawn !== view);
        }
    }

    #release(): void {
        while (this.#drawn.length > MAX_DRAWN_PAGES) {
            const index = this.#drawn.findIndex(
                (view) => !this.#near.has(view),
            );
            if (index === -1) return;
            const [view] = this.#drawn.splice(index, 1);
            view?.reset();
        }
    }
}
