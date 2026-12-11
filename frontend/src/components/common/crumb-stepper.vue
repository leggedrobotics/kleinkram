<!--
    Previous / next buttons with an "N of M" count at the end of the
    breadcrumb bar, for stepping along a list the user came from. J and K step
    as well, as in mail clients and feed readers.
-->
<template>
    <nav
        v-if="total !== undefined && total > 1 && position !== undefined"
        class="row no-wrap items-center crumb-stepper"
        :aria-label="`${noun}s`"
    >
        <span class="text-grey-8 gt-xs crumb-stepper__count">
            {{ noun }} {{ position }} of {{ total }}
        </span>
        <div class="row no-wrap">
            <q-btn
                flat
                class="button-border crumb-stepper__btn"
                icon="sym_o_chevron_left"
                :disable="!previous"
                :to="previous?.to"
                :aria-label="`Previous ${noun.toLowerCase()}`"
            >
                <q-tooltip v-if="previous">
                    {{ previous.name }}
                    <kbd class="q-ml-xs">K</kbd>
                </q-tooltip>
            </q-btn>
            <q-btn
                flat
                class="button-border crumb-stepper__btn"
                style="margin-left: -1px"
                icon="sym_o_chevron_right"
                :disable="!next"
                :to="next?.to"
                :aria-label="`Next ${noun.toLowerCase()}`"
            >
                <q-tooltip v-if="next">
                    {{ next.name }}
                    <kbd class="q-ml-xs">J</kbd>
                </q-tooltip>
            </q-btn>
        </div>
    </nav>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { useRouter } from 'vue-router';

export interface CrumbStep {
    name: string;
    to: RouteLocationRaw;
}

const props = defineProps<{
    /** Singular, capitalized, e.g. `Mission`. */
    noun: string;
    /** 1-based, undefined while loading. */
    position: number | undefined;
    total: number | undefined;
    previous: CrumbStep | undefined;
    next: CrumbStep | undefined;
}>();

const router = useRouter();

const isTyping = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    return (
        target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    );
};

const onKey = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    let target;
    if (event.key === 'j') target = props.next;
    else if (event.key === 'k') target = props.previous;
    if (!target) return;
    event.preventDefault();
    void router.push(target.to);
};

onMounted(() => {
    globalThis.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => {
    globalThis.removeEventListener('keydown', onKey);
});
</script>

<style scoped>
.crumb-stepper {
    gap: 8px;
    flex-shrink: 0;
    margin-left: 16px;
}
.crumb-stepper__count {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.crumb-stepper__btn {
    height: 28px;
    min-height: 28px;
    min-width: 28px;
    padding: 0 2px;
    color: #393939;
}
kbd {
    font-size: 10px;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 3px;
    padding: 0 3px;
}
</style>
