<template>
    <div v-if="count > take" class="pager">
        <span>{{ first }}–{{ last }} of {{ count }}</span>
        <q-btn
            flat
            dense
            round
            size="sm"
            icon="sym_o_chevron_left"
            aria-label="Previous page"
            :disable="page === 0"
            @click="previous"
        />
        <q-btn
            flat
            dense
            round
            size="sm"
            icon="sym_o_chevron_right"
            aria-label="Next page"
            :disable="last >= count"
            @click="next"
        />
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

/** Previous and next for a short list in a drawer; `v-model` is the page, from 0. */
const page = defineModel<number>({ required: true });
const { take, count } = defineProps<{ take: number; count: number }>();

const first = computed(() => page.value * take + 1);
const last = computed(() => Math.min(count, (page.value + 1) * take));

const previous = (): void => {
    page.value -= 1;
};
const next = (): void => {
    page.value += 1;
};
</script>

<style scoped>
.pager {
    align-items: center;
    color: #6f6f6f;
    display: flex;
    font-size: 12px;
    gap: 4px;
    justify-content: flex-end;
}
</style>
