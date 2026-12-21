<template>
    <div class="bg-white rounded-borders border-solid q-pa-md">
        <div class="row justify-between items-center q-mb-md">
            <div class="row items-center q-gutter-x-sm">
                <q-badge color="blue-1" text-color="blue-9">
                    <q-icon name="sym_o_table" size="xs" class="q-mr-xs" />
                    {{ rows.length.toLocaleString() }}
                    {{ rows.length === 1 ? 'row' : 'rows' }}
                </q-badge>
                <q-badge color="blue-1" text-color="blue-9">
                    {{ columns.length }}
                    {{ columns.length === 1 ? 'column' : 'columns' }}
                </q-badge>
                <div class="text-caption text-grey-7">
                    Delimiter: {{ delimiterLabel }}
                </div>
            </div>
            <div v-if="!bare" class="row items-center q-gutter-x-sm">
                <q-btn-toggle
                    v-model="mode"
                    dense
                    flat
                    no-caps
                    toggle-color="primary"
                    size="sm"
                    :options="[
                        { label: 'Table', value: 'table' },
                        { label: 'Source', value: 'source' },
                    ]"
                />
                <q-btn
                    aria-label="Copy content"
                    icon="sym_o_content_copy"
                    flat
                    round
                    dense
                    size="sm"
                    color="grey-7"
                    @click="copyRaw"
                >
                    <q-tooltip>Copy content</q-tooltip>
                </q-btn>
            </div>
        </div>

        <q-banner
            v-if="truncated"
            dense
            class="bg-orange-1 text-orange-9 q-mb-md rounded-borders"
        >
            <template #avatar>
                <q-icon name="sym_o_info" />
            </template>
            Showing the first
            {{ rows.length.toLocaleString() }} rows. Download the file to see
            all of it.
        </q-banner>

        <div
            v-if="mode === 'table' && preamble.length > 0"
            class="csv-preamble q-mb-md"
        >
            <div v-for="(line, index) in preamble" :key="index">
                {{ line }}
            </div>
        </div>

        <div v-if="mode === 'source'" class="code-block bg-grey-1 q-pa-md">
            <pre class="q-ma-none text-code">{{ content }}</pre>
        </div>
        <app-table
            v-else-if="columns.length > 0"
            table-id="csv-rows"
            flat
            bordered
            dense
            :rows="rows"
            :columns="columns"
            row-key="rowIndex"
            class="csv-table"
        />
        <div v-else class="text-grey-6 text-center q-pa-lg">
            No tabular data found
        </div>
    </div>
</template>

<script setup lang="ts">
import AppTable from 'components/common/app-table.vue';
import { QTableColumn, copyToClipboard } from 'quasar';
import { notify } from 'src/services/notify';
import { computed, ref } from 'vue';

const properties = withDefaults(
    defineProps<{
        content: string;
        /** Set when `content` is only the leading slice of a larger file. */
        truncated?: boolean;
        /** Only the table, without the source toggle and copy button. */
        bare?: boolean;
    }>(),
    { truncated: false, bare: false },
);

/** Rendering more than this in the browser is slower than downloading the file. */
const MAX_PREVIEW_ROWS = 5000;

/** Characters scanned to pick the delimiter; a header plus a few rows is plenty. */
const DETECTION_SAMPLE_CHARS = 64 * 1024;
const DETECTION_SAMPLE_RECORDS = 50;

const CANDIDATE_DELIMITERS = [',', ';', '\t', '|'] as const;
type Delimiter = (typeof CANDIDATE_DELIMITERS)[number];

const DELIMITER_LABELS = new Map<Delimiter, string>([
    [',', 'comma'],
    [';', 'semicolon'],
    ['\t', 'tab'],
    ['|', 'pipe'],
]);

const mode = ref<'table' | 'source'>('table');

/**
 * Splits CSV text into records of fields, honoring quoted fields (which may
 * contain the delimiter, newlines, and `""` escapes).
 */
/**
 * Field count without trailing empty fields: rows often end in a delimiter
 * their header does not have ("a,1," under "name,value").
 */
const filledWidth = (record: string[]): number => {
    let width = record.length;
    while (width > 1 && record[width - 1] === '') width--;
    return width;
};

const isBlankRecord = (record: string[]): boolean =>
    record.length <= 1 && (record[0] ?? '').length === 0;

interface ParseOptions {
    /** False when `text` is a prefix, so the trailing partial record is dropped. */
    complete: boolean;
    /** Stop once this many records are parsed, bounding work on huge inputs. */
    maxRecords: number;
}

function parseCsv(
    text: string,
    delimiter: string,
    options: ParseOptions,
): string[][] {
    const records: string[][] = [];
    let record: string[] = [];
    let field = '';
    let inQuotes = false;

    const endField = (): void => {
        record.push(field);
        field = '';
    };
    const endRecord = (): void => {
        endField();
        // A blank line is not a row. Dropping it here rather than after parsing
        // stops it from consuming the record budget, which would otherwise let
        // rows fall off the end without the truncation notice appearing.
        if (!isBlankRecord(record)) records.push(record);
        record = [];
    };

    for (
        let index = 0;
        index < text.length && records.length < options.maxRecords;
        index++
    ) {
        const character = text.charAt(index);

        if (inQuotes) {
            if (character === '"' && text.charAt(index + 1) === '"') {
                field += '"';
                index++;
            } else if (character === '"') {
                inQuotes = false;
            } else {
                field += character;
            }
            continue;
        }

        if (character === delimiter) {
            endField();
            continue;
        }

        switch (character) {
            case '"': {
                // Spreadsheets write ="0042" to keep a value as text; the
                // value is what is inside the quotes.
                if (field === '=') field = '';
                inQuotes = true;
                break;
            }
            case '\n': {
                endRecord();
                break;
            }
            case '\r': {
                break;
            }
            default: {
                field += character;
            }
        }
    }

    // A complete file without a trailing newline still ends on a real record;
    // a prefix almost always ends mid-row, so that fragment is discarded.
    const hasPendingRecord = field.length > 0 || record.length > 0;
    if (
        options.complete &&
        hasPendingRecord &&
        records.length < options.maxRecords
    )
        endRecord();

    return records;
}

/**
 * Picks the delimiter under which the most records share one filled field count
 * of at least two. Exports often put a few "key;value" lines or a note before and
 * after the table, so the records do not all have to agree.
 */
const detection = computed<{ delimiter: Delimiter; width: number }>(() => {
    const sample = properties.content.slice(0, DETECTION_SAMPLE_CHARS);
    // A sample that stops short of the end cuts the last row in half, which
    // would otherwise count as a record of another width.
    const complete =
        !properties.truncated && sample.length === properties.content.length;

    let best = { delimiter: ',' as Delimiter, width: 0, agreeing: 0 };

    for (const candidate of CANDIDATE_DELIMITERS) {
        const records = parseCsv(sample, candidate, {
            complete,
            maxRecords: DETECTION_SAMPLE_RECORDS,
        });
        const counts = new Map<number, number>();
        for (const record of records) {
            const width = filledWidth(record);
            if (width >= 2) counts.set(width, (counts.get(width) ?? 0) + 1);
        }
        for (const [width, agreeing] of counts) {
            if (
                agreeing > best.agreeing ||
                (agreeing === best.agreeing && width > best.width)
            )
                best = { delimiter: candidate, width, agreeing };
        }
    }
    return { delimiter: best.delimiter, width: best.width };
});

const delimiter = computed(() => detection.value.delimiter);

const delimiterLabel = computed(() => DELIMITER_LABELS.get(delimiter.value));

// Parsing stops at the preview cap, so a huge CSV never materialises in full.
const records = computed(() =>
    parseCsv(properties.content, delimiter.value, {
        complete: !properties.truncated,
        maxRecords: MAX_PREVIEW_ROWS + 1,
    }),
);

/** The header is the first record as wide as the table; lines above it are a note. */
const headerIndex = computed(() =>
    Math.max(
        0,
        records.value.findIndex(
            (record) => filledWidth(record) === detection.value.width,
        ),
    ),
);

const preamble = computed(() =>
    records.value
        .slice(0, headerIndex.value)
        .map((record) => record.join(' ').trim()),
);

const tableRecords = computed(() => records.value.slice(headerIndex.value));

const truncated = computed(
    () => properties.truncated || records.value.length > MAX_PREVIEW_ROWS,
);

const columns = computed<QTableColumn[]>(() => {
    const header = tableRecords.value[0];
    if (header === undefined) return [];
    return header.map((label, index) => ({
        name: `c${String(index)}`,
        // A blank header still needs a distinguishable column title.
        label: label.trim() === '' ? `Column ${String(index + 1)}` : label,
        field: `c${String(index)}`,
        align: 'left' as const,
        sortable: true,
    }));
});

const rows = computed(() =>
    tableRecords.value.slice(1).map((record, rowIndex) => {
        const row: Record<string, number | string> = { rowIndex };
        for (const [index, value] of record.entries())
            row[`c${String(index)}`] = value;
        return row;
    }),
);

async function copyRaw(): Promise<void> {
    await copyToClipboard(properties.content);
    notify.success('Content copied');
}
</script>

<style scoped>
.border-solid {
    border: 1px solid #e0e0e0;
}
.text-code {
    font-family: monospace;
    font-size: 13px;
}
.code-block {
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
    border-radius: 4px;
}
.csv-table {
    max-width: 100%;
}
/* $text-secondary */
.csv-preamble {
    color: #525252;
    font-size: 12px;
    line-height: 18px;
}
.csv-table :deep(td) {
    white-space: nowrap;
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
}
</style>
