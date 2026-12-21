<template>
    <div class="file-attachments">
        <div class="row items-end justify-between no-wrap q-mb-md">
            <div>
                <h2 class="text-h5 text-md-h4 q-my-none flex items-center">
                    MCAP attachments
                    <q-icon
                        name="sym_o_info"
                        size="20px"
                        class="q-ml-sm text-grey-7 cursor-help"
                    >
                        <q-tooltip max-width="320px">
                            Files embedded in this MCAP recording. Kleinkram
                            reads them from the recording when you open or
                            download one.
                        </q-tooltip>
                    </q-icon>
                </h2>
                <div class="text-caption text-grey-7 q-mt-xs">
                    {{ summary }}
                </div>
                <div
                    v-if="unindexedCount"
                    class="text-caption text-warning q-mt-xs row items-center q-gutter-x-xs"
                >
                    <q-icon name="sym_o_warning" size="16px" />
                    <span>
                        {{ unindexedCount }} more
                        {{
                            unindexedCount === 1
                                ? 'attachment is'
                                : 'attachments are'
                        }}
                        in the recording but not listed, because its attachment
                        index leaves them out or points to the wrong place, or
                        because the recording holds more than 1,000.
                    </span>
                </div>
            </div>
            <q-btn-toggle
                v-if="structuredCount >= 2"
                v-model="view"
                :options="VIEWS"
                unelevated
                no-caps
                dense
                padding="2px 12px"
                toggle-color="dark"
                class="file-attachments__view"
            />
        </div>

        <smart-search-input
            v-model="search"
            :provider="attachmentSearchProvider"
            :context-data="searchData"
            :highlight-keys="searchKeys"
            :placeholder="
                view === 'fields'
                    ? 'Search, e.g. folder:inspection status:ok'
                    : 'Search, e.g. folder:inspection type:json'
            "
            no-advanced
            class="q-mb-md"
        />

        <table-selection-bar
            :count="selected.length"
            noun="attachment"
            class="q-mb-md q-px-md"
            @clear="clearSelection"
        >
            <q-btn
                flat
                dense
                no-caps
                padding="6px"
                icon="sym_o_download"
                color="white"
                label="Download"
                :loading="downloadingSelected"
                @click="downloadSelected"
            />
        </table-selection-bar>

        <div
            v-if="needsFields && fieldsProgress.done < fieldsProgress.total"
            class="row items-center q-gutter-sm text-grey-7 q-mb-sm"
        >
            <q-spinner size="1.2em" />
            <span>
                Reading {{ fieldsProgress.done }} of
                {{ fieldsProgress.total }} attachments…
            </span>
        </div>

        <app-table
            v-if="view === 'rows'"
            v-model:selected="selected"
            v-model:pagination="rowsPagination"
            table-id="file-attachments"
            :rows="filteredRows"
            :columns="rowColumns"
            row-key="index"
            selection="multiple"
            flat
            bordered
        >
            <template #body="props">
                <q-tr
                    :key="props.key"
                    :props="props"
                    :data-attachment-row="props.row.index"
                    class="cursor-pointer"
                    @click="() => toggle(props.row.index)"
                >
                    <q-td auto-width @click.stop>
                        <q-checkbox
                            v-model="props.selected"
                            color="grey-8"
                            dense
                            :aria-label="`Select ${props.row.attachment.name}`"
                        />
                    </q-td>
                    <q-td auto-width>
                        <q-icon
                            :name="
                                open.has(props.row.index)
                                    ? 'sym_o_expand_less'
                                    : 'sym_o_expand_more'
                            "
                            size="20px"
                            class="text-grey-8"
                        />
                    </q-td>
                    <q-td
                        v-for="col in props.cols.slice(1)"
                        :key="col.name"
                        :props="props"
                    >
                        <template v-if="col.name === 'name'">
                            <AttachmentName
                                :attachment="props.row.attachment"
                                :prefix="prefix"
                            />
                        </template>
                        <template v-else-if="col.name === 'logTime'">
                            <app-timestamp :value="props.row.logTime" />
                        </template>
                        <template v-else-if="col.name === 'createTime'">
                            <app-timestamp :value="props.row.createTime" />
                        </template>
                        <template v-else-if="col.name === 'actions'">
                            <q-btn
                                flat
                                round
                                dense
                                color="primary"
                                icon="sym_o_more_vert"
                                :aria-label="`Actions for ${props.row.attachment.name}`"
                                @click.stop
                            >
                                <action-menu>
                                    <menu-item
                                        icon="sym_o_download"
                                        label="Download"
                                        @click="() => download(props.row.index)"
                                    />
                                    <menu-item
                                        icon="sym_o_link"
                                        label="Copy link"
                                        @click="
                                            () =>
                                                copy(
                                                    linkTo(
                                                        props.row.attachment,
                                                    ),
                                                    'Link',
                                                )
                                        "
                                    />
                                    <menu-item
                                        icon="sym_o_content_copy"
                                        label="Copy name"
                                        @click="
                                            () =>
                                                copy(
                                                    props.row.attachment.name,
                                                    'Name',
                                                )
                                        "
                                    />
                                </action-menu>
                            </q-btn>
                        </template>
                        <template v-else>{{ col.value }}</template>
                    </q-td>
                </q-tr>

                <q-tr
                    v-if="open.has(props.row.index)"
                    :key="`${props.key}:open`"
                    :props="props"
                >
                    <q-td colspan="100%" class="file-attachments__open">
                        <div class="file-attachments__open-body">
                            <div
                                class="row items-center q-gutter-x-md text-caption text-grey-7 q-mb-sm"
                            >
                                <span class="col">
                                    {{
                                        props.row.attachment.mediaType ||
                                        'unknown type'
                                    }}
                                    ·
                                    {{ formatSize(props.row.attachment.size) }}
                                </span>
                                <q-btn
                                    v-if="texts[props.row.index] !== undefined"
                                    flat
                                    dense
                                    no-caps
                                    size="sm"
                                    color="primary"
                                    icon="sym_o_content_copy"
                                    label="Copy"
                                    @click="
                                        () =>
                                            copy(
                                                texts[props.row.index] ?? '',
                                                'Content',
                                            )
                                    "
                                />
                                <q-btn
                                    flat
                                    dense
                                    no-caps
                                    size="sm"
                                    color="primary"
                                    icon="sym_o_download"
                                    label="Download"
                                    :loading="
                                        busy[props.row.index] === 'download'
                                    "
                                    @click="() => download(props.row.index)"
                                />
                            </div>
                            <q-btn-toggle
                                v-if="hasSourceToggle(props.row.attachment)"
                                :model-value="shownAs(props.row.index)"
                                :options="SHOW_AS"
                                unelevated
                                no-caps
                                dense
                                padding="2px 12px"
                                toggle-color="dark"
                                class="q-mb-sm bg-white"
                                @update:model-value="
                                    (value: ShowAs) =>
                                        (showAs[props.row.index] = value)
                                "
                            />
                            <div
                                v-if="!hasPreview(props.row.attachment)"
                                class="text-grey-7"
                            >
                                No preview for this type. Download it to open
                                it.
                            </div>
                            <q-spinner
                                v-else-if="!previewLoaded(props.row.index)"
                                size="1.5em"
                                color="grey-7"
                            />
                            <template
                                v-else-if="
                                    shownAs(props.row.index) === 'rendered'
                                "
                            >
                                <HtmlAttachmentView
                                    v-if="
                                        renderKindOf(props.row.attachment) ===
                                        'html'
                                    "
                                    :html="texts[props.row.index] ?? ''"
                                    :title="props.row.attachment.name"
                                />
                                <GpxAttachmentView
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'gpx'
                                    "
                                    :xml="texts[props.row.index] ?? ''"
                                />
                                <MarkdownViewer
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'markdown'
                                    "
                                    :content="texts[props.row.index] ?? ''"
                                    :images="
                                        embeddedImages(props.row.attachment)
                                    "
                                    bare
                                />
                                <CsvViewer
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'csv'
                                    "
                                    :content="texts[props.row.index] ?? ''"
                                    bare
                                />
                                <PdfViewer
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'pdf'
                                    "
                                    :data="media[props.row.index]?.data"
                                />
                                <ImageViewer
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'image'
                                    "
                                    :url="media[props.row.index]?.url"
                                    :mime-type="
                                        mediaMimeType(props.row.attachment)
                                    "
                                    :alt="props.row.attachment.name"
                                />
                                <video
                                    v-else-if="
                                        renderKindOf(props.row.attachment) ===
                                        'video'
                                    "
                                    :src="media[props.row.index]?.url"
                                    controls
                                    preload="metadata"
                                    class="file-attachments__video rounded-borders"
                                />
                                <TextLogViewer
                                    v-else
                                    :text="texts[props.row.index] ?? ''"
                                    :size="props.row.attachment.size"
                                />
                            </template>
                            <!-- eslint-disable vue/no-v-html -- the highlighter escapes its input -->
                            <pre
                                v-else-if="isYaml(props.row.attachment)"
                                class="attachment__content bg-white q-pa-md q-ma-none rounded-borders"
                                v-html="
                                    highlightYaml(texts[props.row.index] ?? '')
                                "
                            ></pre>
                            <!-- eslint-enable vue/no-v-html -->
                            <pre
                                v-else
                                class="attachment__content bg-white q-pa-md q-ma-none rounded-borders"
                                >{{ texts[props.row.index] }}</pre>
                        </div>
                    </q-td>
                </q-tr>
            </template>
        </app-table>

        <app-table
            v-else
            v-model:selected="selected"
            table-id="file-attachment-fields"
            :rows="filteredRows"
            :columns="fieldColumns"
            row-key="index"
            selection="multiple"
            flat
            bordered
            class="file-attachments__fields"
        >
            <template #body-selection="props">
                <q-checkbox v-model="props.selected" color="grey-8" dense />
            </template>
            <template #body-cell-name="props">
                <q-td :props="props">
                    <AttachmentName
                        :attachment="props.row.attachment"
                        :prefix="prefix"
                    />
                </q-td>
            </template>
            <template #no-data>
                <div class="full-width text-center text-grey-7 q-pa-md">
                    {{
                        fieldsProgress.done < fieldsProgress.total
                            ? 'Reading attachments…'
                            : 'No JSON or YAML attachment matches.'
                    }}
                </div>
            </template>
        </app-table>
        <div
            v-if="view === 'fields' && hiddenInFields > 0"
            class="text-caption text-grey-7 q-mt-sm"
        >
            {{ hiddenInFields }} matching
            {{ hiddenInFields === 1 ? 'attachment is' : 'attachments are' }}
            not JSON or YAML and not shown here.
        </div>
    </div>
</template>

<script setup lang="ts">
import ActionMenu from 'components/common/action-menu.vue';
import AppTable from 'components/common/app-table.vue';
import AppTimestamp from 'components/common/app-timestamp.vue';
import MenuItem from 'components/common/menu-item.vue';
import SmartSearchInput from 'components/common/smart-search-input.vue';
import TableSelectionBar from 'components/common/table-selection-bar.vue';
import type { QTableColumn } from 'quasar';
import { copyToClipboard } from 'quasar';
import type { EmbeddedImages } from 'src/composables/use-markdown-images';
import {
    DEFAULT_TABLE_PAGE_SIZE,
    loadTablePageSize,
} from 'src/composables/use-table-page-size';
import {
    type FieldValue,
    folderOf,
    isMediaKind,
    isStructured,
    isText,
    isYaml,
    matchesQuery,
    mediaMimeType,
    parseAttachmentQuery,
    parseFields,
    renderKindOf,
    sharedFieldPaths,
    sharedPrefix,
    typeLabelOf,
    usesFields,
} from 'src/services/attachment-fields';
import { formatDate } from 'src/services/date-formating';
import type { RecordingAttachment } from 'src/services/decoding-strategies/recording-insights';
import { formatSize } from 'src/services/general-formatting';
import { highlightYaml } from 'src/services/highlight-yaml';
import { imageUrl } from 'src/services/image-blob';
import { notify } from 'src/services/notify';
import {
    type AttachmentSearchData,
    attachmentSearchKeys,
    attachmentSearchProvider,
} from 'src/services/suggestions/attachment-search-provider';
import {
    computed,
    nextTick,
    onBeforeUnmount,
    reactive,
    ref,
    shallowReactive,
    watch,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AttachmentName from './attachment-name.vue';
import GpxAttachmentView from './gpx-attachment-view.vue';
import HtmlAttachmentView from './html-attachment-view.vue';
import CsvViewer from './viewers/csv-viewer.vue';
import ImageViewer from './viewers/image-viewer.vue';
import MarkdownViewer from './viewers/markdown-viewer.vue';
import PdfViewer from './viewers/pdf-viewer.vue';
import TextLogViewer from './viewers/text-log-viewer.vue';

const properties = defineProps<{
    attachments: RecordingAttachment[];
    read: (index: number) => Promise<Uint8Array | undefined>;
    /** Attachments in the recording that its attachment index leaves out. */
    unindexedCount?: number | null;
}>();

type View = 'rows' | 'fields';
const VIEWS = [
    { label: 'Rows', value: 'rows' },
    { label: 'Fields', value: 'fields' },
];
type ShowAs = 'rendered' | 'source';
const SHOW_AS = [
    { label: 'Rendered', value: 'rendered' },
    { label: 'Source', value: 'source' },
];

/** A wider table stops being readable; the search narrows it further. */
const MAX_FIELD_COLUMNS = 24;
const PARALLEL_READS = 6;

interface Row {
    index: number;
    attachment: RecordingAttachment;
    logTime: Date;
    createTime: Date;
}

const view = ref<View>('rows');
const search = ref('');
const selected = ref<Row[]>([]);
const open = reactive(new Set<number>());
const texts = reactive<Record<number, string | undefined>>({});
const fields = reactive<Record<number, Record<string, FieldValue> | undefined>>(
    {},
);
const busy = reactive<Record<number, 'view' | 'download' | undefined>>({});
const downloadingSelected = ref(false);
const showAs = reactive<Record<number, ShowAs | undefined>>({});
/** A PDF is opened from its bytes, an image or video from an object URL. */
const media = shallowReactive<
    Record<number, { data?: Uint8Array; url?: string } | undefined>
>({});

const hasPreview = (attachment: RecordingAttachment): boolean =>
    isText(attachment) || renderKindOf(attachment) !== undefined;

/** The log viewer already shows the text, so it has no source view. */
const hasSourceToggle = (attachment: RecordingAttachment): boolean => {
    const kind = renderKindOf(attachment);
    return kind !== undefined && kind !== 'log' && isText(attachment);
};

const previewLoaded = (index: number): boolean => {
    const attachment = properties.attachments[index];
    if (!attachment) return false;
    if (!isMediaKind(renderKindOf(attachment)))
        return texts[index] !== undefined;
    return (
        media[index] !== undefined &&
        (!isText(attachment) || texts[index] !== undefined)
    );
};

const shownAs = (index: number): ShowAs => {
    const attachment = properties.attachments[index];
    if (!attachment || !renderKindOf(attachment)) return 'source';
    return showAs[index] ?? 'rendered';
};
const fieldsProgress = reactive({ done: 0, total: 0 });

const nanosToDate = (nanos: bigint): Date =>
    new Date(Number(nanos / 1_000_000n));

const rows = computed<Row[]>(() =>
    properties.attachments.map((attachment, index) => ({
        index,
        attachment,
        logTime: nanosToDate(attachment.logTime),
        createTime: nanosToDate(attachment.createTime),
    })),
);

/** Left out of the names shown, so rows of one kind differ where they differ. */
const prefix = computed(() =>
    sharedPrefix(filteredRows.value.map((row) => row.attachment.name)),
);

const allSame = (values: unknown[]): boolean =>
    values.length > 1 && values.every((value) => value === values[0]);

const sameMediaType = computed(() =>
    allSame(properties.attachments.map((a) => a.mediaType)),
);
const sameLogTime = computed(() =>
    allSame(properties.attachments.map((a) => a.logTime)),
);
const sameCreateTime = computed(() =>
    allSame(properties.attachments.map((a) => a.createTime)),
);

/** Values every attachment shares move here instead of filling a column. */
const summary = computed(() => {
    const list = properties.attachments;
    const matching = matchingRows.value.map((row) => row.attachment);
    const total = matching.reduce((sum, a) => sum + a.size, 0);
    const noun = list.length === 1 ? 'attachment' : 'attachments';
    const parts = [
        matching.length === list.length
            ? `${list.length.toLocaleString()} ${noun}`
            : `${matching.length.toLocaleString()} of ${list.length.toLocaleString()} ${noun}`,
        formatSize(total),
    ];
    const first = list[0];
    if (first && sameMediaType.value) parts.push(`all ${first.mediaType}`);
    if (first && sameLogTime.value) {
        parts.push(`all logged at ${formatDate(nanosToDate(first.logTime))}`);
    }
    if (prefix.value) parts.push(`names start with ${prefix.value}`);
    return parts.join(' · ');
});

const structuredCount = computed(
    () => properties.attachments.filter((a) => isStructured(a)).length,
);

const searchData = computed<AttachmentSearchData>(() => ({
    attachments: properties.attachments,
    fields: Object.values(fields).filter((row) => row !== undefined),
}));
const searchKeys = computed(() => attachmentSearchKeys(searchData.value));

const query = computed(() => parseAttachmentQuery(search.value));
const needsFields = computed(
    () => view.value === 'fields' || usesFields(query.value),
);

const matchingRows = computed(() =>
    rows.value.filter((row) =>
        matchesQuery(row.attachment, fields[row.index], query.value),
    ),
);

const filteredRows = computed(() =>
    view.value === 'fields'
        ? matchingRows.value.filter((row) => fields[row.index] !== undefined)
        : matchingRows.value,
);

const hiddenInFields = computed(
    () => matchingRows.value.length - filteredRows.value.length,
);

const rowColumns = computed<QTableColumn<Row>[]>(() => [
    { name: 'expand', label: '', field: () => '', align: 'left' },
    {
        name: 'name',
        label: 'Name',
        field: (row) => row.attachment.name,
        align: 'left',
        sortable: true,
    },
    ...(sameMediaType.value
        ? []
        : [
              {
                  name: 'type',
                  label: 'Type',
                  field: (row: Row) => typeLabelOf(row.attachment),
                  align: 'left' as const,
                  sortable: true,
              },
          ]),
    ...(sameLogTime.value
        ? []
        : [
              {
                  name: 'logTime',
                  label: 'Log time',
                  field: (row: Row) => row.logTime.getTime(),
                  align: 'left' as const,
                  sortable: true,
              },
          ]),
    ...(sameCreateTime.value
        ? []
        : [
              {
                  name: 'createTime',
                  label: 'Created',
                  field: (row: Row) => row.createTime.getTime(),
                  align: 'left' as const,
                  sortable: true,
              },
          ]),
    {
        name: 'size',
        label: 'Size',
        field: (row) => row.attachment.size,
        format: (value: number) => formatSize(value),
        align: 'right',
        sortable: true,
    },
    { name: 'actions', label: '', field: () => '', align: 'right' },
]);

const formatField = (value: FieldValue | undefined): string => {
    if (value === undefined) return '';
    if (value === null) return 'null';
    if (typeof value === 'number') return value.toLocaleString('en-US');
    return String(value);
};

const compareFields = (
    a: FieldValue | undefined,
    b: FieldValue | undefined,
): number => {
    if (a === undefined || a === null)
        return b === undefined || b === null ? 0 : 1;
    if (b === undefined || b === null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
};

const fieldColumns = computed<QTableColumn<Row>[]>(() => {
    const parsed = filteredRows.value
        .map((row) => fields[row.index])
        .filter((value) => value !== undefined);
    const paths = sharedFieldPaths(parsed, MAX_FIELD_COLUMNS);
    return [
        {
            name: 'name',
            label: 'Name',
            field: (row) => row.attachment.name,
            align: 'left',
            sortable: true,
        },
        ...paths.map((path): QTableColumn<Row> => ({
            name: `field:${path}`,
            label: path,
            field: (row) => fields[row.index]?.[path],
            format: (value: FieldValue | undefined) => formatField(value),
            align: 'left',
            sortable: true,
            sort: compareFields,
            classes: 'file-attachments__field',
        })),
    ];
});

async function load(
    index: number,
    purpose: 'view' | 'download',
): Promise<Uint8Array | undefined> {
    busy[index] = purpose;
    try {
        const data = await properties.read(index);
        if (!data) throw new Error('attachment not found in the file');
        return data;
    } catch (error: unknown) {
        notify.error(
            `Failed to read attachment: ${
                error instanceof Error ? error.message : String(error)
            }`,
            { error },
        );
        return undefined;
    } finally {
        busy[index] = undefined;
    }
}

/**
 * Counts listings; a read started for an earlier one, or before the tab
 * closed, is dropped.
 */
let listing = 0;

async function loadText(index: number): Promise<string | undefined> {
    const known = texts[index];
    if (known !== undefined) return known;
    const started = listing;
    const data = await load(index, 'view');
    if (!data || started !== listing) return undefined;
    const text = new TextDecoder().decode(data);
    texts[index] = text;
    return text;
}

async function readImage(path: string): Promise<Blob | undefined> {
    const index = properties.attachments.findIndex(
        (attachment) => attachment.name === path,
    );
    const attachment = properties.attachments[index];
    if (!attachment) return undefined;
    const data = await properties.read(index);
    return (
        data &&
        new Blob([new Uint8Array(data)], { type: mediaMimeType(attachment) })
    );
}

/**
 * The images a Markdown attachment can show: the recording's other
 * attachments. One object per folder, so an open preview keeps its images
 * across renders.
 */
const embeddedImages = computed(() => {
    const paths = new Set(
        properties.attachments
            .filter((attachment) => renderKindOf(attachment) === 'image')
            .map((attachment) => attachment.name),
    );
    const byFolder = new Map<string, EmbeddedImages>();
    return (attachment: RecordingAttachment): EmbeddedImages => {
        const folder = folderOf(attachment.name);
        let images = byFolder.get(folder);
        if (!images) {
            images = { folder, paths, read: readImage };
            byFolder.set(folder, images);
        }
        return images;
    };
});

function forgetMedia(index: number): void {
    const url = media[index]?.url;
    if (url) URL.revokeObjectURL(url);
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete media[index];
}

/** Reads what an open row shows: its text, its bytes, or both for an SVG. */
async function loadPreview(index: number): Promise<void> {
    const attachment = properties.attachments[index];
    if (!attachment) return;
    const kind = renderKindOf(attachment);
    if (!isMediaKind(kind)) {
        await loadText(index);
        return;
    }
    if (media[index] !== undefined || busy[index] === 'view') return;
    const started = listing;
    const data = await load(index, 'view');
    if (!data || started !== listing || !open.has(index)) return;
    if (isText(attachment)) texts[index] = new TextDecoder().decode(data);
    if (kind === 'pdf') {
        media[index] = { data };
        return;
    }
    const url = await imageUrl(
        new Blob([new Uint8Array(data)], { type: mediaMimeType(attachment) }),
    );
    if (started !== listing || !open.has(index)) URL.revokeObjectURL(url);
    else media[index] = { url };
}

/*
 * The open rows live in the URL as `?attachment=<name>`, so a link shows the
 * same previews. Names rather than positions: a link to a file keeps working
 * for its other versions.
 */
const route = useRoute();
const router = useRouter();
const linkedNames = computed(() => {
    const value = route.query.attachment;
    return (Array.isArray(value) ? value : [value]).filter(
        (name): name is string => typeof name === 'string' && name !== '',
    );
});

function linkTo(attachment: RecordingAttachment): string {
    const { href } = router.resolve({
        query: {
            ...route.query,
            tab: 'attachments',
            attachment: attachment.name,
        },
    });
    return new URL(href, globalThis.location.href).href;
}

function toggle(index: number): void {
    const attachment = properties.attachments[index];
    if (!attachment) return;
    const others = linkedNames.value.filter((name) => name !== attachment.name);
    const names = open.has(index) ? others : [...others, attachment.name];
    void router.replace({
        query: {
            ...route.query,
            attachment: names.length > 0 ? names : undefined,
        },
    });
}

watch(
    [linkedNames, () => properties.attachments],
    ([names, attachments]) => {
        const wanted = new Set(
            attachments.flatMap((attachment, index) =>
                names.includes(attachment.name) ? [index] : [],
            ),
        );
        for (const index of open) {
            if (wanted.has(index)) continue;
            open.delete(index);
            forgetMedia(index);
        }
        for (const index of wanted) {
            if (open.has(index)) continue;
            open.add(index);
            const attachment = attachments[index];
            if (attachment && hasPreview(attachment)) void loadPreview(index);
        }
    },
    { immediate: true },
);

const rowsPagination = ref({
    page: 1,
    rowsPerPage:
        loadTablePageSize('file-attachments') ?? DEFAULT_TABLE_PAGE_SIZE,
});

// A link opens on the page of the attachment it names and scrolls it into view.
let revealed = false;
watch(
    () => properties.attachments,
    async (attachments) => {
        const name = linkedNames.value[0];
        if (revealed || attachments.length === 0 || !name) return;
        revealed = true;
        const position = filteredRows.value.findIndex(
            (row) => row.attachment.name === name,
        );
        const row = filteredRows.value[position];
        if (!row) return;
        rowsPagination.value = {
            ...rowsPagination.value,
            page: Math.floor(position / rowsPagination.value.rowsPerPage) + 1,
        };
        await nextTick();
        document
            .querySelector(
                `[data-attachment-row="${CSS.escape(String(row.index))}"]`,
            )
            ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    },
    { immediate: true },
);

let fieldsStarted = false;

/** Reads every JSON and YAML attachment once, a few at a time. */
async function loadAllFields(): Promise<void> {
    if (fieldsStarted) return;
    fieldsStarted = true;
    const pending = rows.value.filter((row) => isStructured(row.attachment));
    fieldsProgress.total = pending.length;
    fieldsProgress.done = 0;
    const started = listing;
    const next = async (): Promise<void> => {
        for (let row = pending.shift(); row; row = pending.shift()) {
            const text = await loadText(row.index);
            if (started !== listing) return;
            if (text !== undefined) {
                fields[row.index] = parseFields(row.attachment, text);
            }
            fieldsProgress.done++;
        }
    };
    await Promise.all(Array.from({ length: PARALLEL_READS }, next));
}

watch(
    needsFields,
    (needed) => {
        if (needed) void loadAllFields();
    },
    { immediate: true },
);

/*
 * Texts and fields are kept per row position, so another listing (a new
 * version arriving on a refetch) starts them over, and the open rows read
 * their new content.
 */
const listingKey = computed(() =>
    JSON.stringify(
        properties.attachments.map((a) => [
            a.name,
            a.size.toString(),
            a.logTime.toString(),
            a.createTime.toString(),
        ]),
    ),
);
watch(listingKey, () => {
    listing++;
    for (const index of Object.keys(media)) forgetMedia(Number(index));
    for (const store of [texts, fields, busy, showAs]) {
        for (const key of Object.keys(store)) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
            delete store[Number(key)];
        }
    }
    fieldsStarted = false;
    fieldsProgress.done = 0;
    fieldsProgress.total = 0;
    for (const index of open) {
        const attachment = properties.attachments[index];
        if (attachment && hasPreview(attachment)) void loadPreview(index);
    }
    if (needsFields.value) void loadAllFields();
});

onBeforeUnmount(() => {
    listing++;
    for (const index of Object.keys(media)) forgetMedia(Number(index));
});

function save(attachment: RecordingAttachment, data: Uint8Array): void {
    const url = URL.createObjectURL(
        new Blob([new Uint8Array(data)], {
            type: attachment.mediaType || 'application/octet-stream',
        }),
    );
    const link = document.createElement('a');
    link.href = url;
    // Attachment names are often paths; the browser wants a bare file name.
    link.download = attachment.name.split('/').pop() ?? attachment.name;
    link.click();
    URL.revokeObjectURL(url);
}

async function download(index: number): Promise<void> {
    const attachment = properties.attachments[index];
    const data = await load(index, 'download');
    if (attachment && data) save(attachment, data);
}

async function downloadSelected(): Promise<void> {
    downloadingSelected.value = true;
    try {
        for (const row of selected.value) await download(row.index);
    } finally {
        downloadingSelected.value = false;
    }
}

function clearSelection(): void {
    selected.value = [];
}

async function copy(value: string, what: string): Promise<void> {
    await copyToClipboard(value);
    notify.success(`${what} copied`);
}
</script>

<style scoped>
.file-attachments__open {
    background: #f4f4f4;
    padding: 12px 16px 16px 76px;
}

/* The table keeps the width its columns need; a long log or source line
   scrolls inside its own box instead of widening every row. */
.file-attachments__open-body {
    contain: inline-size;
}

.file-attachments__video {
    display: block;
    max-width: 100%;
    max-height: min(70vh, 720px);
    background: black;
}

.file-attachments__fields :deep(.file-attachments__field) {
    white-space: nowrap;
    max-width: 280px;
    overflow: hidden;
    text-overflow: ellipsis;
}

/* Same muted palette as the action script viewer. */
.attachment__content :deep(.tok-key) {
    color: #0b5fa5;
}
.attachment__content :deep(.tok-punctuation) {
    color: #8a8a8a;
}
.attachment__content :deep(.tok-number) {
    color: #b35c00;
}
.attachment__content :deep(.tok-builtin) {
    color: #7b4fb5;
}
.attachment__content :deep(.tok-string) {
    color: #0a7c4a;
}
.attachment__content :deep(.tok-comment) {
    color: #8a8a8a;
    font-style: italic;
}

.attachment__content {
    width: 100%;
    max-height: 420px;
    overflow: auto;
    font-family: monospace;
    font-size: 13px;
    border: 1px solid #e0e0e0;
}
</style>
