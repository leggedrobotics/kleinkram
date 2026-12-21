import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import {
    computed,
    type ComputedRef,
    onBeforeUnmount,
    type Ref,
    ref,
    watch,
} from 'vue';
import {
    hasExactPositions,
    isRandomAccess,
    type TimedMessage,
    timeOfPosition,
    type TopicTimeline,
} from './topic-timeline';

export interface FrameCursorOptions {
    messages: () => TimedMessage[];
    timeline: () => TopicTimeline;
    isLoading: () => boolean;
    load: (request: RangeRequest) => void;
    /** Messages loaded ahead of the playhead, so stepping does not wait. */
    ahead?: number;
    /**
     * Messages kept in memory around the playhead. Heavy messages (point
     * clouds, maps) keep few; scrubbing back loads them again.
     */
    retain?: number;
    /**
     * Load every message before the playhead too, for previews that replay
     * the topic up to it (diagnostics).
     */
    contiguous?: boolean;
    /** Milliseconds per step while playing. */
    playInterval?: number;
}

export interface FrameCursor {
    /** Position of the message the user picked, loaded or not. */
    position: Ref<number>;
    /** The loaded message closest to `position`, shown meanwhile. */
    current: ComputedRef<TimedMessage | undefined>;
    /** Whether `current` is not yet the picked message. */
    isPending: ComputedRef<boolean>;
    /** Whether a load ended without the picked message. */
    isUnavailable: Ref<boolean>;
    total: ComputedRef<number>;
    isPlaying: Ref<boolean>;
    seek: (position: number) => void;
    step: (direction: number) => void;
    togglePlay: () => void;
}

/** How long the playhead has to rest before its message is loaded. */
const SETTLE_MS = 90;

/**
 * Picks a message of a topic by position, loading it and its neighbors when
 * they are not loaded yet; what is loaded keeps showing meanwhile.
 */
export function useFrameCursor(options: FrameCursorOptions): FrameCursor {
    const ahead = options.ahead ?? 3;
    const position = ref(0);
    const isPlaying = ref(false);

    const total = computed(() =>
        Math.max(options.timeline().total, options.messages().length),
    );

    const byPosition = computed(() => {
        const map = new Map<number, TimedMessage>();
        for (const message of options.messages()) {
            if (message.index !== undefined) map.set(message.index, message);
        }
        return map;
    });

    /** The loaded message logged closest to `time`. */
    const nearestInTime = (time: bigint): TimedMessage | undefined => {
        const messages = options.messages();
        let low = 0;
        let high = messages.length - 1;
        if (high < 0) return undefined;
        while (low < high) {
            const mid = Math.floor((low + high) / 2);
            if ((messages[mid]?.logTime ?? 0n) < time) low = mid + 1;
            else high = mid;
        }
        const after = messages[low];
        const before = messages[low - 1];
        if (!before || !after) return after ?? before;
        return time - before.logTime <= after.logTime - time ? before : after;
    };

    /** The loaded message with the closest position, by position. */
    const nearestInPosition = (target: number): TimedMessage | undefined => {
        let best: TimedMessage | undefined;
        let bestDistance = Infinity;
        for (const [index, message] of byPosition.value) {
            const distance = Math.abs(index - target);
            if (distance < bestDistance) {
                best = message;
                bestDistance = distance;
            }
        }
        return best;
    };

    const isLoaded = (target: number): boolean => {
        if (hasExactPositions(options.timeline())) {
            return byPosition.value.has(target);
        }
        // Positions are estimates: a message within half a chunk's spacing
        // of the estimated time counts as the one at `target`.
        const time = timeOfPosition(options.timeline(), target);
        if (time === undefined) return false;
        const found = nearestInTime(time);
        if (!found) return false;
        const timeline = options.timeline();
        const spacing =
            timeline.start !== undefined && timeline.end !== undefined
                ? (timeline.end - timeline.start) /
                  BigInt(Math.max(1, timeline.total))
                : 0n;
        const distance =
            found.logTime > time ? found.logTime - time : time - found.logTime;
        return distance <= spacing / 2n;
    };

    const current = computed(() => {
        const target = position.value;
        if (hasExactPositions(options.timeline())) {
            return byPosition.value.get(target) ?? nearestInPosition(target);
        }
        const time = timeOfPosition(options.timeline(), target);
        return time === undefined ? undefined : nearestInTime(time);
    });

    const isPending = computed(() => !isLoaded(position.value));
    const isUnavailable = ref(false);

    let lastRequest = '';
    const requestAround = (): void => {
        const target = position.value;
        const count = total.value;
        if (count === 0) return;
        const timeline = options.timeline();

        let start = target;
        const end = Math.min(count, target + ahead + 1);
        if (options.contiguous) {
            start = 0;
            while (start < end && isLoaded(start)) start++;
        } else if (isLoaded(target)) {
            // Only what is missing ahead
            while (start < end && isLoaded(start)) start++;
        } else {
            start = Math.max(0, target - 1);
        }
        if (start >= end) return;

        // Asked for already since the playhead moved: a read that brought
        // nothing would otherwise be repeated each time it ends. A request
        // made during a read is not remembered, because a reader without an
        // index drops it and it has to be asked again when that read ends.
        const key = `${String(start)}:${String(end)}`;
        if (key === lastRequest) {
            if (!options.isLoading() && isPending.value) {
                isUnavailable.value = true;
                stopPlaying();
            }
            return;
        }
        lastRequest = options.isLoading() ? '' : key;

        const request: RangeRequest = { indexRange: { start, end } };
        const around = timeOfPosition(timeline, target);
        if (
            options.retain !== undefined &&
            around !== undefined &&
            isRandomAccess(timeline) &&
            !options.contiguous
        ) {
            request.retain = { around, max: options.retain };
        }
        options.load(request);
    };

    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleLoad = (): void => {
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            settleTimer = undefined;
            requestAround();
        }, SETTLE_MS);
    };

    watch(
        position,
        () => {
            lastRequest = '';
            isUnavailable.value = false;
            scheduleLoad();
        },
        { immediate: true },
    );
    // A read that ended may have left the neighbors still missing
    watch(
        () => options.isLoading(),
        (loading) => {
            if (!loading) scheduleLoad();
        },
    );

    const seek = (target: number): void => {
        const clamped = Math.min(
            Math.max(0, Math.round(target)),
            Math.max(0, total.value - 1),
        );
        if (clamped !== position.value) {
            position.value = clamped;
        } else if (isUnavailable.value) {
            // Picking the message that failed again tries it again
            lastRequest = '';
            isUnavailable.value = false;
            scheduleLoad();
        }
    };

    const step = (direction: number): void => {
        seek(position.value + direction);
    };

    let playTimer: ReturnType<typeof setInterval> | undefined;
    const stopPlaying = (): void => {
        if (playTimer !== undefined) clearInterval(playTimer);
        playTimer = undefined;
        isPlaying.value = false;
    };
    const togglePlay = (): void => {
        if (isPlaying.value) {
            stopPlaying();
            return;
        }
        if (position.value >= total.value - 1) seek(0);
        // Playing on from a message that cannot be loaded starts at the next
        else if (isUnavailable.value) step(1);
        isPlaying.value = true;
        playTimer = setInterval(() => {
            // Waits for the message instead of skipping it
            if (isPending.value) return;
            if (position.value >= total.value - 1) {
                stopPlaying();
                return;
            }
            step(1);
        }, options.playInterval ?? 200);
    };

    onBeforeUnmount(() => {
        stopPlaying();
        if (settleTimer !== undefined) clearTimeout(settleTimer);
    });

    return {
        position,
        current,
        isPending,
        isUnavailable,
        total,
        isPlaying,
        seek,
        step,
        togglePlay,
    };
}
