<template>
    <div v-if="entries.length > 0">
        <div class="row items-baseline q-gutter-x-sm q-mb-sm">
            <div class="text-h6">State history</div>
            <span class="help-text"
                >{{ formatDuration(totalSeconds) }} total</span
            >
        </div>

        <div class="state-history">
            <div class="state-history__phases">
                <div class="state-history__bar">
                    <div
                        v-for="phase in timedPhases"
                        :key="phase.uuid"
                        :class="[
                            `bg-${getActionColor(phase.state)}`,
                            {
                                'state-history__segment--running':
                                    phase.running,
                            },
                        ]"
                        class="state-history__segment"
                        :style="{ flexGrow: phase.seconds }"
                    >
                        <q-tooltip>
                            {{ phase.state }} ·
                            {{ formatDuration(phase.seconds) }}
                        </q-tooltip>
                    </div>
                </div>
                <div class="state-history__legend">
                    <span v-for="total in stateTotals" :key="total.state">
                        <span
                            class="state-history__swatch"
                            :class="`bg-${getActionColor(total.state)}`"
                        />
                        {{ stateLabel(total.state) }}
                        <strong>{{ formatDuration(total.seconds) }}</strong>
                    </span>
                </div>
            </div>

            <div
                v-for="phase in phases"
                :key="phase.uuid"
                class="state-history__row"
            >
                <span>
                    <q-badge
                        :color="getActionColor(phase.state)"
                        :label="phase.state"
                        :class="{
                            'state-history__badge--running': phase.running,
                        }"
                        :style="
                            phase.running
                                ? {
                                      '--halo': colors.getPaletteColor(
                                          getActionColor(phase.state),
                                      ),
                                  }
                                : undefined
                        "
                    />
                </span>
                <span class="state-history__cause">{{ phase.cause }}</span>
                <span class="state-history__duration">
                    {{
                        phase.seconds === null
                            ? ''
                            : formatDuration(phase.seconds)
                    }}
                </span>
                <span class="state-history__time">
                    {{ formatTime(phase.createdAt) }}
                    <q-tooltip>{{ formatDate(phase.createdAt) }}</q-tooltip>
                </span>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import type { ActionStateTransitionDto } from '@kleinkram/api-dto/types/actions/action-state-history.dto';
import { ActionState, isTerminalActionState } from '@kleinkram/shared';
import { colors } from 'quasar';
import { formatDuration } from 'src/services/date-formating';
import { getActionColor } from 'src/services/generic';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{ entries: ActionStateTransitionDto[] }>();

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
    timer = setInterval(() => {
        now.value = Date.now();
    }, 1000);
});

onBeforeUnmount(() => {
    clearInterval(timer);
});

const toMs = (date: string | Date) => new Date(date).getTime();

/**
 * Each state lasts until the next transition. A terminal state has no end,
 * so it gets no duration and no bar segment; the state the action is in
 * right now runs until the current time.
 */
const phases = computed(() =>
    props.entries.map((entry, index) => {
        const next = props.entries[index + 1];
        const terminal = isTerminalActionState(entry.state);
        const running = !next && !terminal;
        let end: number | undefined;
        if (next) end = toMs(next.createdAt);
        else if (running) end = now.value;
        return {
            uuid: entry.uuid,
            state: entry.state,
            cause: entry.cause,
            createdAt: entry.createdAt,
            running,
            seconds:
                end === undefined
                    ? null
                    : Math.max(0, (end - toMs(entry.createdAt)) / 1000),
        };
    }),
);

const timedPhases = computed(() =>
    phases.value.flatMap((phase) =>
        phase.seconds === null ? [] : [{ ...phase, seconds: phase.seconds }],
    ),
);

const totalSeconds = computed(() =>
    timedPhases.value.reduce((sum, phase) => sum + phase.seconds, 0),
);

const stateTotals = computed(() => {
    const totals = new Map<ActionState, number>();
    for (const phase of timedPhases.value) {
        totals.set(phase.state, (totals.get(phase.state) ?? 0) + phase.seconds);
    }
    return [...totals].map(([state, seconds]) => ({ state, seconds }));
});

const stateLabel = (state: ActionState) =>
    state.charAt(0) + state.slice(1).toLowerCase();

// Clock time is enough while the whole history fits into one day.
const spansSeveralDays = computed(() => {
    const first = props.entries[0];
    const last = props.entries.at(-1);
    if (!first || !last) return false;
    return (
        new Date(first.createdAt).toDateString() !==
        new Date(last.createdAt).toDateString()
    );
});

const formatTime = (date: string | Date) =>
    spansSeveralDays.value
        ? new Date(date).toLocaleString(undefined, {
              dateStyle: 'short',
              timeStyle: 'medium',
          })
        : new Date(date).toLocaleTimeString();

const formatDate = (date: string | Date) => new Date(date).toLocaleString();
</script>

<style scoped>
.state-history {
    background-color: #ffffff;
    border: 1px solid #e0e0e0;
    border-radius: 4px;
}

.state-history__phases {
    padding: 14px 16px 12px;
    border-bottom: 1px solid #e0e0e0;
}

.state-history__bar {
    display: flex;
    gap: 2px;
    height: 8px;
    border-radius: 2px;
    overflow: hidden;
}

/* A phase of a few milliseconds still gets a visible sliver. */
.state-history__segment {
    flex-basis: 0;
    min-width: 3px;
}

.state-history__segment--running {
    background-image: repeating-linear-gradient(
        135deg,
        transparent 0 6px,
        rgb(255 255 255 / 30%) 6px 12px
    );
}

.state-history__legend {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 18px;
    margin-top: 8px;
    color: #525252;
    font-size: 12px;
    line-height: 16px;
}

.state-history__legend strong {
    margin-left: 4px;
    color: #161616;
    font-weight: 500;
}

.state-history__swatch {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border-radius: 2px;
}

.state-history__row {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr) 72px 96px;
    align-items: center;
    gap: 12px;
    padding: 10px 16px;
}

.state-history__row + .state-history__row {
    border-top: 1px solid #e0e0e0;
}

.state-history__cause {
    color: #161616;
    overflow-wrap: anywhere;
}

/* The state the action is in right now sends out a ring in its own color;
   the badge stays solid so its label keeps full contrast. */
.state-history__badge--running {
    animation: state-history-halo 1.6s ease-out infinite;
}

@keyframes state-history-halo {
    from {
        box-shadow: 0 0 0 0 color-mix(in srgb, var(--halo) 60%, transparent);
    }

    to {
        box-shadow: 0 0 0 7px color-mix(in srgb, var(--halo) 0%, transparent);
    }
}

@media (prefers-reduced-motion: reduce) {
    .state-history__badge--running {
        animation: none;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--halo) 35%, transparent);
    }
}

.state-history__duration,
.state-history__time {
    color: #525252;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    text-align: right;
}

@media (max-width: 599px) {
    .state-history__row {
        grid-template-columns: auto minmax(0, 1fr);
        row-gap: 4px;
    }

    .state-history__duration {
        text-align: left;
    }
}
</style>
