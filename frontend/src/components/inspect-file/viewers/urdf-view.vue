<template>
    <div class="urdf-view">
        <div class="row items-center no-wrap q-gutter-x-sm q-mb-sm">
            <q-btn-toggle
                v-model="view"
                :options="VIEWS"
                unelevated
                no-caps
                dense
                padding="2px 12px"
                toggle-color="dark"
                class="urdf-view__toggle"
            />
            <q-space />
            <q-btn
                aria-label="Copy XML"
                icon="sym_o_content_copy"
                flat
                round
                dense
                size="sm"
                color="grey-7"
                @click="copy"
            >
                <q-tooltip>Copy XML</q-tooltip>
            </q-btn>
        </div>

        <div v-if="view === 'tree'" class="urdf-view__box">
            <div class="row urdf-view__stats">
                <div class="col urdf-view__stat">
                    <div class="urdf-view__stat-label">Robot</div>
                    <div class="font-mono ellipsis">
                        {{ summary.robotName || '—' }}
                    </div>
                </div>
                <div class="col urdf-view__stat">
                    <div class="urdf-view__stat-label">Links</div>
                    <div>{{ summary.linkCount }}</div>
                </div>
                <div class="col urdf-view__stat">
                    <div class="urdf-view__stat-label">Joints</div>
                    <div>
                        {{ summary.jointCount
                        }}<span v-if="movableLabel" class="text-grey-7">
                            · {{ movableLabel }}</span
                        >
                    </div>
                </div>
                <div class="col urdf-view__stat">
                    <div class="urdf-view__stat-label">Materials</div>
                    <div>{{ summary.materialCount }}</div>
                </div>
                <div class="col urdf-view__stat">
                    <div class="urdf-view__stat-label">Meshes</div>
                    <div>{{ summary.meshCount }}</div>
                </div>
            </div>

            <div class="urdf-view__tree">
                <div
                    v-for="row in summary.rows"
                    :key="row.link"
                    class="row items-center no-wrap urdf-view__row"
                >
                    <span class="font-mono urdf-view__guide">{{
                        row.guide
                    }}</span>
                    <span
                        v-if="row.joint"
                        class="urdf-view__joint-type q-mr-sm"
                        :class="`urdf-view__joint-type--${jointClass(row.joint.type)}`"
                        >{{ row.joint.type }}</span
                    >
                    <span class="font-mono">{{ row.link }}</span>
                    <span
                        v-if="row.joint"
                        class="font-mono text-grey-6 q-ml-sm ellipsis"
                        >{{ row.joint.name }}</span
                    >
                    <q-space />
                    <span class="text-grey-6 q-ml-md no-wrap">{{
                        row.geometry || '—'
                    }}</span>
                </div>
            </div>
        </div>

        <div v-else class="urdf-view__box urdf-view__code">
            <div
                class="font-mono urdf-view__lines"
                :class="{ 'urdf-view__lines--clipped': !showAll && clipped }"
            >
                <div
                    v-for="(line, index) in visibleLines"
                    :key="index"
                    class="urdf-view__line"
                >
                    <span class="urdf-view__line-number">{{
                        index + 1
                    }}</span><span
                        v-for="(token, tokenIndex) in line"
                        :key="tokenIndex"
                        :class="`xml-${token.kind}`"
                        >{{ token.text }}</span
                    >
                </div>
            </div>
            <div v-if="clipped && !showAll" class="urdf-view__more">
                <q-btn
                    outline
                    rounded
                    dense
                    no-caps
                    size="sm"
                    color="grey-8"
                    padding="2px 12px"
                    :label="showAllLabel"
                    class="bg-white"
                    @click="expand"
                />
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { UrdfSummary } from '../../../utils/urdf';
import { tokenizeXmlLine } from '../../../utils/urdf';

const properties = defineProps<{
    summary: UrdfSummary;
    formatted: string;
}>();

const emit = defineEmits<{ copy: [text: string] }>();

type View = 'tree' | 'xml';
const VIEWS: { label: string; value: View }[] = [
    { label: 'Tree', value: 'tree' },
    { label: 'XML', value: 'xml' },
];
const view = ref<View>('tree');

const movableLabel = computed(() =>
    Object.entries(properties.summary.movableJoints)
        .map(([type, count]) => `${String(count)} ${type}`)
        .join(', '),
);

const jointClass = (type: string): string => {
    if (type === 'fixed') return 'fixed';
    if (type === 'continuous') return 'continuous';
    return 'movable';
};

const COLLAPSED_LINES = 40;
const showAll = ref(false);
const lines = computed(() =>
    properties.formatted.split('\n').map((line) => tokenizeXmlLine(line)),
);
const clipped = computed(() => lines.value.length > COLLAPSED_LINES);
const showAllLabel = computed(
    () => `Show all ${String(lines.value.length)} lines`,
);
const expand = (): void => {
    showAll.value = true;
};
const copy = (): void => {
    emit('copy', properties.formatted);
};
const visibleLines = computed(() =>
    showAll.value ? lines.value : lines.value.slice(0, COLLAPSED_LINES),
);
</script>

<style scoped>
.font-mono {
    font-family: 'Roboto Mono', monospace;
}
.urdf-view__toggle {
    border: 1px solid #e0e0e0;
}
.urdf-view__box {
    border: 1px solid #e0e0e0;
    border-radius: 4px;
    background: #fff;
}
.urdf-view__stats {
    border-bottom: 1px solid #e0e0e0;
}
.urdf-view__stat {
    min-width: 0;
    padding: 8px 14px;
    border-right: 1px solid #eeeeee;
    font-size: 14px;
    font-weight: 500;
}
.urdf-view__stat:last-child {
    border-right: 0;
}
.urdf-view__stat-label {
    font-size: 11px;
    font-weight: 400;
    color: #9e9e9e;
}
.urdf-view__tree {
    padding: 8px 14px 10px;
    max-height: var(--preview-stage-height, 480px);
    overflow: auto;
}
.urdf-view__row {
    height: 26px;
    font-size: 12.5px;
}
.urdf-view__guide {
    white-space: pre;
    color: #bdbdbd;
}
.urdf-view__joint-type {
    font-size: 11px;
    line-height: 16px;
    padding: 0 5px;
    border-radius: 3px;
    border: 1px solid #e0e0e0;
    color: #757575;
}
.urdf-view__joint-type--continuous {
    color: #2e7d32;
    border-color: #c8e6c9;
    background: #e8f5e9;
}
.urdf-view__joint-type--movable {
    color: #1565c0;
    border-color: #bbdefb;
    background: #e3f2fd;
}
.urdf-view__code {
    position: relative;
    background: #fafafa;
}
.urdf-view__lines {
    padding: 6px 0;
    font-size: 11.5px;
    line-height: 1.6;
    overflow-x: auto;
}
.urdf-view__lines--clipped {
    padding-bottom: 40px;
}
.urdf-view__line {
    white-space: pre;
}
.urdf-view__line-number {
    display: inline-block;
    width: 40px;
    padding-right: 12px;
    text-align: right;
    color: #bdbdbd;
    user-select: none;
}
.urdf-view__more {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 24px 0 8px;
    text-align: center;
    background: linear-gradient(transparent, #fafafa 60%);
}
.xml-punct {
    color: #9e9e9e;
}
.xml-tag {
    color: #1565c0;
}
.xml-attr {
    color: #6a1b9a;
}
.xml-value {
    color: #2e7d32;
}
.xml-comment {
    color: #9e9e9e;
    font-style: italic;
}
</style>
