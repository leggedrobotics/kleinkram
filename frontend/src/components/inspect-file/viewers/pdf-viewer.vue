<template>
    <div ref="root" class="pdf-viewer rounded-borders">
        <div class="pdf-viewer__bar row no-wrap items-center q-px-sm">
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
                            @click="() => setScale(String(preset))"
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

        <div
            class="pdf-viewer__frame"
            :style="{ height: fullscreen ? undefined : height }"
        >
            <div ref="container" class="pdf-viewer__scroll">
                <div class="pdfViewer" />
            </div>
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
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import type { PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { loadPdfjs } from 'src/services/pdf/load-pdfjs';
import {
    computed,
    onBeforeUnmount,
    onMounted,
    ref,
    shallowRef,
    watch,
} from 'vue';

const properties = withDefaults(
    defineProps<{
        /** Where the PDF is read from; undefined while it is being resolved. */
        url: string | undefined;
        /** Height of the scrolling frame, any CSS length. */
        height?: string;
    }>(),
    { height: 'min(80vh, 1100px)' },
);

const SCALE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

const root = ref<HTMLDivElement>();
const container = ref<HTMLDivElement>();
const fullscreen = ref(false);
const viewer = shallowRef<PDFViewer>();
const loading = ref(true);
const error = ref('');
const pageCount = ref(0);
const page = ref(1);
const pageInput = ref('1');
const scale = ref(1);
/** pdf.js `auto` fits the width, but no larger than 125 %. */
const scaleValue = ref('auto');
const FITTED_SCALES = new Set(['auto', 'page-width', 'page-fit']);

let task: PDFDocumentLoadingTask | undefined;
/**
 * Counts the calls of `open`. A call goes on only while it is the latest:
 * one that resumes after a newer call started must not show its document.
 */
let request = 0;
let pdf: PDFDocumentProxy | undefined;
let resizeObserver: ResizeObserver | undefined;
let linkService: PDFLinkService | undefined;

const scaleLabel = computed(() => {
    if (scaleValue.value === 'auto') return 'Auto';
    if (scaleValue.value === 'page-width') return 'Fit width';
    if (scaleValue.value === 'page-fit') return 'Fit page';
    return `${String(Math.round(scale.value * 100))}%`;
});

watch(page, (value) => {
    pageInput.value = String(value);
});

function goToPage(): void {
    const target = Number.parseInt(pageInput.value, 10);
    if (viewer.value && target >= 1 && target <= pageCount.value)
        viewer.value.currentPageNumber = target;
    else pageInput.value = String(page.value);
}

function setScale(value: string): void {
    if (viewer.value) viewer.value.currentScaleValue = value;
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
    if (next !== undefined) setScale(String(next));
}

function toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.value?.requestFullscreen();
}

function onFullscreenChange(): void {
    fullscreen.value = document.fullscreenElement === root.value;
}

async function close(): Promise<void> {
    const closing = task;
    task = undefined;
    pdf = undefined;
    pageCount.value = 0;
    await closing?.destroy();
}

async function open(url: string): Promise<void> {
    const current = ++request;
    const isCurrent = (): boolean => current === request;
    await close();
    if (!isCurrent()) return;
    loading.value = true;
    error.value = '';
    try {
        const { library, viewer: viewerModule } = await loadPdfjs();
        if (!isCurrent() || !container.value) return;
        if (!viewer.value) {
            const eventBus = new viewerModule.EventBus();
            linkService = new viewerModule.PDFLinkService({
                eventBus,
                externalLinkTarget: viewerModule.LinkTarget.BLANK,
                externalLinkRel: 'noopener noreferrer nofollow',
            });
            const created = new viewerModule.PDFViewer({
                container: container.value,
                eventBus,
                linkService,
            });
            linkService.setViewer(created);
            eventBus.on('pagesinit', () => {
                created.currentScaleValue = scaleValue.value;
            });
            eventBus.on('pagechanging', (event: { pageNumber: number }) => {
                page.value = event.pageNumber;
            });
            eventBus.on(
                'scalechanging',
                (event: { scale: number; presetValue?: string }) => {
                    scale.value = event.scale;
                    scaleValue.value = event.presetValue ?? String(event.scale);
                },
            );
            viewer.value = created;
        }

        const loadingTask = library.getDocument({
            url,
            isEvalSupported: false,
        });
        task = loadingTask;
        const loaded = await loadingTask.promise;
        if (!isCurrent()) return;
        pdf = loaded;
        viewer.value.setDocument(loaded);
        linkService?.setDocument(loaded);
        pageCount.value = loaded.numPages;
        page.value = 1;
    } catch (error_: unknown) {
        if (isCurrent())
            error.value =
                error_ instanceof Error ? error_.message : String(error_);
    } finally {
        if (isCurrent()) loading.value = false;
    }
}

watch(
    () => properties.url,
    (url) => {
        if (url) void open(url);
    },
);

onMounted(() => {
    document.addEventListener('fullscreenchange', onFullscreenChange);
    if (properties.url) void open(properties.url);
    // A fitted scale is recomputed when the frame changes width.
    resizeObserver = new ResizeObserver(() => {
        if (viewer.value && pdf && FITTED_SCALES.has(scaleValue.value))
            viewer.value.currentScaleValue = scaleValue.value;
    });
    if (container.value) resizeObserver.observe(container.value);
});

onBeforeUnmount(() => {
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    resizeObserver?.disconnect();
    request++;
    void close();
});
</script>

<style scoped>
.pdf-viewer {
    border: 1px solid #e0e0e0;
    background: white;
    overflow: hidden;
}
.pdf-viewer__bar {
    min-height: 36px;
    border-bottom: 1px solid #e0e0e0;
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
    background: #f2f2f2;
}
.pdf-viewer:fullscreen {
    display: flex;
    flex-direction: column;
}
.pdf-viewer:fullscreen .pdf-viewer__frame {
    flex: 1;
}
/* pdf.js requires an absolutely positioned scroll container. */
.pdf-viewer__scroll {
    position: absolute;
    inset: 0;
    overflow: auto;
}
.pdf-viewer__overlay {
    position: absolute;
    inset: 0;
    gap: 8px;
}
.pdf-viewer :deep(.pdfViewer .page) {
    margin: 12px auto;
    border: none;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.18);
}
</style>
