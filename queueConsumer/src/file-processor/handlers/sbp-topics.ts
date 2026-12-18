import {
    SbpClock,
    sbpMessageName,
    sbpTypeLabel,
    scanSbpFrames,
} from '@kleinkram/shared';
import {
    concat,
    TimelineTopics,
    TopicTimeline,
    windows,
} from './topic-timeline';

/** Bytes scanned at once. */
const WINDOW_BYTES = 8 * 1024 * 1024;

/**
 * Reads an SBP receiver log once, front to back: one topic per message type
 * with its count, coverage and rate, and the recording window from the GPS
 * time of the messages. Messages before the first full GPS time are counted
 * without a time.
 */
export async function readSbpTopics(
    source: AsyncIterable<Uint8Array>,
    { windowBytes = WINDOW_BYTES }: { windowBytes?: number } = {},
): Promise<TimelineTopics> {
    const timeline = new TopicTimeline();
    const clock = new SbpClock();
    const scan = (bytes: Uint8Array, final: boolean): number => {
        const { frames, endOffset } = scanSbpFrames(bytes, { final });
        for (const frame of frames)
            timeline.add(
                sbpMessageName(frame.type),
                `SBP ${sbpTypeLabel(frame.type)}`,
                clock.timeOf(bytes, frame),
            );
        return endOffset;
    };

    // A frame cut by the window end is read again with the next one; the
    // scan holds back at most one frame's worth of bytes.
    let carry: Uint8Array = new Uint8Array(0);
    for await (const window of windows(source, windowBytes)) {
        const bytes = concat(carry, window);
        carry = bytes.slice(scan(bytes, false));
    }
    if (carry.length > 0) scan(carry, true);
    return timeline.finish();
}
