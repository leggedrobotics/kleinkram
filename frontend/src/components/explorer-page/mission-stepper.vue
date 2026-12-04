<!--
    Steps to the previous or next mission of the project, in the order of the
    project's missions table. Sits at the end of the breadcrumb bar, next to
    the "project / mission" trail it moves along.
-->
<template>
    <nav
        v-if="total !== undefined && total > 1 && position !== undefined"
        class="row no-wrap items-center mission-stepper"
        aria-label="Missions"
    >
        <span class="text-grey-8 gt-xs mission-stepper__count">
            Mission {{ position }} of {{ total }}
        </span>
        <div class="row no-wrap">
            <q-btn
                flat
                class="button-border mission-stepper__btn"
                icon="sym_o_chevron_left"
                :disable="!previous"
                :to="previous?.to"
                aria-label="Previous mission"
            >
                <q-tooltip v-if="previous">
                    {{ previous.name }}
                    <kbd class="q-ml-xs">K</kbd>
                </q-tooltip>
            </q-btn>
            <q-btn
                flat
                class="button-border mission-stepper__btn"
                style="margin-left: -1px"
                icon="sym_o_chevron_right"
                :disable="!next"
                :to="next?.to"
                aria-label="Next mission"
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
import { useMissionNeighbours } from 'src/composables/use-mission-neighbours';
import { onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const { previous, next, position, total } = useMissionNeighbours();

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
    if (event.key === 'j') target = next.value;
    else if (event.key === 'k') target = previous.value;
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
.mission-stepper {
    gap: 8px;
    flex-shrink: 0;
    margin-left: 16px;
}
.mission-stepper__count {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.mission-stepper__btn {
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
