<template>
    <div ref="root" class="pdf-viewer rounded-borders">
        <div ref="bar" class="pdf-viewer__bar row no-wrap items-center q-px-sm">
            <template v-if="pageCount > 0">
                <input
                    v-model="pageInput"
                    class="pdf-viewer__page"
                    inputmode="numeric"
                    aria-label="Page"
                    @keyup.enter="goToPage"
                    @blur="goToPage"
                />
                <span class="text-grey-7 q-ml-xs">/ {{ pageCount }}</span>
            </template>
            <q-space />
            <q-btn
                flat
                dense
                round
                size="sm"
                icon="sym_o_remove"
                aria-label="Zoom out"
                :disable="pageCount === 0"
                @click="zoomOut"
            />
            <q-btn
                flat
                dense
                no-caps
                size="sm"
                class="pdf-viewer__scale"
                :label="scaleLabel"
                :disable="pageCount === 0"
            >
                <q-menu auto-close>
                    <q-list dense>
                        <q-item clickable @click="fitAuto">
                            <q-item-section>Auto</q-item-section>
                        </q-item>
                        <q-item clickable @click="fitWidth">
                            <q-item-section>Fit width</q-item-section>
                        </q-item>
                        <q-item clickable @click="fitPage">
                            <q-item-section>Fit page</q-item-section>
                        </q-item>
                        <q-separator />
                        <q-item
                            v-for="preset in SCALE_PRESETS"
                            :key="preset"
                            clickable
                            @click="() => setScale(preset)"
                        >
                            <q-item-section>
                                {{ Math.round(preset * 100) }}%
                            </q-item-section>
                        </q-item>
                    </q-list>
                </q-menu>
            </q-btn>
            <q-btn
                flat
                dense
                round
                size="sm"
                icon="sym_o_add"
                aria-label="Zoom in"
                :disable="pageCount === 0"
                @click="zoomIn"
            />
            <q-btn
                flat
                dense
                round
                size="sm"
                :icon="
                    fullscreen ? 'sym_o_fullscreen_exit' : 'sym_o_fullscreen'
                "
                :aria-label="fullscreen ? 'Exit full screen' : 'Full screen'"
                :disable="pageCount === 0"
                @click="toggleFullscreen"
            >
                <q-tooltip>
                    {{ fullscreen ? 'Exit full screen' : 'Full screen' }}
                </q-tooltip>
            </q-btn>
            <slot name="actions" />
        </div>

        <div class="pdf-viewer__frame">
            <div ref="container" class="pdf-viewer__pages pdfViewer" />
            <div
                ref="viewport"
                class="pdf-viewer__viewport"
                aria-hidden="true"
            />
            <div
                v-if="loading"
                class="pdf-viewer__overlay column flex-center text-grey-7"
            >
                <q-spinner-dots size="2em" />
                <span>Loading PDF...</span>
            </div>
            <div
                v-else-if="error"
                class="pdf-viewer__overlay column flex-center q-pa-md text-center"
            >
                <q-icon
                    name="sym_o_error"
                    size="28px"
                    color="negative"
                    class="q-mb-sm"
                />
                <span class="text-body1">The PDF could not be shown</span>
                <span class="text-caption text-grey-7 q-mt-xs">
                    {{ error }}
                </span>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';
import { loadPdfjs } from 'src/services/pdf/load-pdfjs';
import {
    PdfPageColumn,
    type PdfScale,
    type VisibleArea,
} from 'src/services/pdf/pdf-page-column';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const properties = defineProps<{
    /** Where the PDF is read from; undefined while it is being resolved. */
    url?: string | undefined;
    /** The PDF itself, for one that is already in memory, such as an attachment. */
    data?: Uint8Array | undefined;
}>();

type PdfSource = { url: string } | { data: Uint8Array };

const source = (): PdfSource | undefined => {
    if (properties.data) return { data: properties.data };
    if (properties.url) return { url: properties.url };
    return undefined;
};

const SCALE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

const root = ref<HTMLDivElement>();
const bar = ref<HTMLDivElement>();
const container = ref<HTMLDivElement>();
/** Covers the window, so a resize observer sees its height change. */
const viewport = ref<HTMLDivElement>();
const fullscreen = ref(false);
const loading = ref(true);
const error = ref('');
const pageCount = ref(0);
const page = ref(1);
const pageInput = ref('1');
const scale = ref(1);
const scaleValue = ref<PdfScale>('auto');
/** Where the bar sticks: right below the app's header. */
const stickyTop = ref(0);

let task: PDFDocumentLoadingTask | undefined;
/**
 * Counts the calls of `open`. A call goes on only while it is the latest:
 * one that resumes after a newer call started must not show its document.
 */
let request = 0;
let column: PdfPageColumn | undefined;
let resizeObserver: ResizeObserver | undefined;
let scrollFrame = 0;

const scaleLabel = computed(() => {
    if (scaleValue.value === 'auto') return 'Auto';
    if (scaleValue.value === 'page-width') return 'Fit width';
    if (scaleValue.value === 'page-fit') return 'Fit page';
    return `${String(Math.round(scale.value * 100))}%`;
});

watch(page, (value) => {
    pageInput.value = String(value);
});

/**
 * What the reader sees of the pages: below the bar and, in full screen,
 * inside the scrolling pages; otherwise the document scrolls them.
 */
function visibleArea(): VisibleArea {
    if (fullscreen.value && container.value) {
        const { top, bottom } = container.value.getBoundingClientRect();
        return { top, bottom };
    }
    const barHeight = bar.value?.offsetHeight ?? 0;
    return { top: stickyTop.value + barHeight, bottom: window.innerHeight };
}

function scrollBy(pixels: number): void {
    if (fullscreen.value) container.value?.scrollBy(0, pixels);
    else window.scrollBy(0, pixels);
}

function goToPage(): void {
    const target = Number.parseInt(pageInput.value, 10);
    if (column && target >= 1 && target <= pageCount.value)
        column.goToPage(target);
    else pageInput.value = String(page.value);
}

function setScale(value: PdfScale): void {
    scaleValue.value = value;
    column?.setScale(value);
}

function fitAuto(): void {
    setScale('auto');
}

function fitWidth(): void {
    setScale('page-width');
}

function fitPage(): void {
    setScale('page-fit');
}

function zoomIn(): void {
    zoom(1);
}

function zoomOut(): void {
    zoom(-1);
}

function zoom(direction: 1 | -1): void {
    const current = scale.value;
    const next =
        direction === 1
            ? SCALE_PRESETS.find((preset) => preset > current + 0.01)
            : SCALE_PRESETS.findLast((preset) => preset < current - 0.01);
    if (next !== undefined) setScale(next);
}

function toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.value?.requestFullscreen();
}

/**
 * A fitted scale is recomputed when the column changes width or the part of
 * it on screen changes height. The column itself grows taller as pages
 * change size, which must not refit.
 */
let fittedSize = { width: 0, height: 0 };
function refit(): void {
    const area = visibleArea();
    const size = {
        width: container.value?.clientWidth ?? 0,
        height: area.bottom - area.top,
    };
    const widthChanged = size.width !== fittedSize.width;
    const heightChanged = size.height !== fittedSize.height;
    fittedSize = size;
    const value = scaleValue.value;
    if (typeof value !== 'string') return;
    if (widthChanged || (heightChanged && value !== 'page-width'))
        column?.setScale(value);
}

function onFullscreenChange(): void {
    const current = page.value;
    fullscreen.value = document.fullscreenElement === root.value;
    column?.observe(fullscreen.value ? (container.value ?? null) : null);
    // The pages move between scrolling inside the viewer and with the
    // document, so the reader is taken back to the page they were on.
    requestAnimationFrame(() => {
        refit();
        column?.goToPage(current);
    });
}

function onScroll(): void {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        column?.updatePage();
    });
}

async function close(): Promise<void> {
    const closing = task;
    task = undefined;
    column?.destroy();
    column = undefined;
    pageCount.value = 0;
    await closing?.destroy();
}

async function open(from: PdfSource): Promise<void> {
    const current = ++request;
    const isCurrent = (): boolean => current === request;
    await close();
    if (!isCurrent()) return;
    loading.value = true;
    error.value = '';
    try {
        const pdfjs = await loadPdfjs();
        if (!isCurrent()) return;
        const loadingTask = pdfjs.library.getDocument(
            'url' in from
                ? {
                      url: from.url,
                      // Only the parts of the file that the drawn pages need
                      // are downloaded, in range requests, so a large scanned
                      // PDF does not load in full.
                      disableStream: true,
                      disableAutoFetch: true,
                      rangeChunkSize: 1024 * 1024,
                  }
                : // pdf.js takes over the buffer it is given, so it reads a
                  // copy and the caller can open the same bytes again.
                  { data: new Uint8Array(from.data) },
        );
        task = loadingTask;
        const pdf = await loadingTask.promise;
        if (!isCurrent() || !container.value) return;

        const created = await PdfPageColumn.create(pdfjs, pdf, {
            container: container.value,
            visibleArea,
            scrollBy,
            onPageChange: (value) => {
                page.value = value;
            },
            onScaleChange: (value) => {
                scale.value = value;
            },
        });
        if (!isCurrent()) {
            created.destroy();
            return;
        }
        column = created;
        pageCount.value = created.pageCount;
        page.value = 1;
        created.setScale(scaleValue.value);
    } catch (error_: unknown) {
        if (isCurrent())
            error.value =
                error_ instanceof Error ? error_.message : String(error_);
    } finally {
        if (isCurrent()) loading.value = false;
    }
}

watch(
    () => [properties.url, properties.data],
    () => {
        const from = source();
        if (from) void open(from);
    },
);

onMounted(() => {
    stickyTop.value =
        document.querySelector<HTMLElement>('.q-header')?.offsetHeight ?? 0;
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('scroll', onScroll, {
        capture: true,
        passive: true,
    });
    const from = source();
    if (from) void open(from);
    resizeObserver = new ResizeObserver(refit);
    if (container.value) resizeObserver.observe(container.value);
    if (viewport.value) resizeObserver.observe(viewport.value);
});

onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    document.removeEventListener('scroll', onScroll, { capture: true });
    cancelAnimationFrame(scrollFrame);
    resizeObserver?.disconnect();
    request++;
    void close();
});
</script>

<style scoped>
.pdf-viewer__viewport {
    position: fixed;
    inset: 0;
    visibility: hidden;
    pointer-events: none;
}

.pdf-viewer {
    border: 1px solid #e0e0e0;
    background: white;
    /* clip, unlike hidden, keeps the bar sticky */
    overflow: clip;
}
.pdf-viewer__bar {
    position: sticky;
    top: v-bind('`${stickyTop}px`');
    z-index: 1;
    min-height: 36px;
    border-bottom: 1px solid #e0e0e0;
    background: white;
    gap: 2px;
}
.pdf-viewer__page {
    width: 3.5em;
    padding: 2px 6px;
    text-align: right;
    border: 1px solid #d0d0d0;
    border-radius: 4px;
    font: inherit;
}
.pdf-viewer__scale {
    min-width: 72px;
}
.pdf-viewer__frame {
    position: relative;
    min-height: 240px;
    background: #f2f2f2;
}
/* Pages zoomed wider than the column scroll sideways on their own. */
.pdf-viewer__pages {
    overflow-x: auto;
    padding: 1px 0;
}
.pdf-viewer:fullscreen {
    display: flex;
    flex-direction: column;
}
.pdf-viewer:fullscreen .pdf-viewer__bar {
    position: static;
}
.pdf-viewer:fullscreen .pdf-viewer__frame {
    flex: 1;
    min-height: 0;
}
.pdf-viewer:fullscreen .pdf-viewer__pages {
    position: absolute;
    inset: 0;
    overflow: auto;
}
.pdf-viewer__overlay {
    position: absolute;
    inset: 0;
    gap: 8px;
}
.pdf-viewer :deep(.pdfViewer .page.pdf-page--failed)::before {
    content: 'This page could not be loaded. Reload to try again.';
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1;
    color: #757575;
    background: white;
}
.pdf-viewer :deep(.pdfViewer .page) {
    margin: 12px auto;
    border: none;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
}
</style>
