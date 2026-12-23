<template>
    <div class="anymal-state-viewer">
        <ViewerLayout
            :messages="messages"
            :total-count="totalCount"
            :is-loading="messages.length === 0"
            :copy-message="cursor.current.value"
            hide-summary
        >
            <div
                v-if="shownState"
                class="row q-col-gutter-md relative-position"
            >
                <PendingOverlay
                    :show="cursor.isPending.value"
                    :failed="cursor.isUnavailable.value"
                    unit="State"
                />
                <!-- State & Frame -->
                <div class="col-12 row q-col-gutter-md">
                    <div class="col-6">
                        <div class="text-caption text-grey-7">State</div>
                        <div class="text-h6">{{ shownState.state }}</div>
                    </div>
                    <div class="col-6">
                        <div class="text-caption text-grey-7">Frame ID</div>
                        <div>
                            <q-badge color="grey-3" text-color="black">
                                {{ shownState.header.frame_id }}
                            </q-badge>
                        </div>
                    </div>
                </div>

                <q-separator class="col-12 q-my-sm" />

                <!-- Pose -->
                <div class="col-12">
                    <div class="text-subtitle2 q-mb-xs text-primary">Pose</div>
                    <div class="row q-col-gutter-sm">
                        <div class="col-12 col-sm-6">
                            <div class="text-caption text-grey-7">Position</div>
                            <div class="text-body2">
                                X:
                                {{ shownState.pose.pose.position.x.toFixed(4)
                                }}<br />
                                Y:
                                {{ shownState.pose.pose.position.y.toFixed(4)
                                }}<br />
                                Z:
                                {{ shownState.pose.pose.position.z.toFixed(4) }}
                            </div>
                        </div>
                        <div class="col-12 col-sm-6">
                            <div class="text-caption text-grey-7">
                                Orientation
                            </div>
                            <div class="text-body2">
                                X:
                                {{
                                    shownState.pose.pose.orientation.x.toFixed(
                                        4,
                                    )
                                }}<br />
                                Y:
                                {{
                                    shownState.pose.pose.orientation.y.toFixed(
                                        4,
                                    )
                                }}<br />
                                Z:
                                {{
                                    shownState.pose.pose.orientation.z.toFixed(
                                        4,
                                    )
                                }}<br />
                                W:
                                {{
                                    shownState.pose.pose.orientation.w.toFixed(
                                        4,
                                    )
                                }}
                            </div>
                        </div>
                    </div>
                </div>

                <q-separator class="col-12 q-my-sm" />

                <!-- Twist -->
                <div class="col-12">
                    <div class="text-subtitle2 q-mb-xs text-primary">Twist</div>
                    <div class="row q-col-gutter-sm">
                        <div class="col-12 col-sm-6">
                            <div class="text-caption text-grey-7">Linear</div>
                            <div class="text-body2">
                                X:
                                {{ shownState.twist.twist.linear.x.toFixed(4)
                                }}<br />
                                Y:
                                {{ shownState.twist.twist.linear.y.toFixed(4)
                                }}<br />
                                Z:
                                {{ shownState.twist.twist.linear.z.toFixed(4) }}
                            </div>
                        </div>
                        <div class="col-12 col-sm-6">
                            <div class="text-caption text-grey-7">Angular</div>
                            <div class="text-body2">
                                X:
                                {{ shownState.twist.twist.angular.x.toFixed(4)
                                }}<br />
                                Y:
                                {{ shownState.twist.twist.angular.y.toFixed(4)
                                }}<br />
                                Z:
                                {{
                                    shownState.twist.twist.angular.z.toFixed(4)
                                }}
                            </div>
                        </div>
                    </div>
                </div>

                <q-separator class="col-12 q-my-sm" />

                <!-- Summary -->
                <div class="col-12 row q-col-gutter-md">
                    <div class="col-6">
                        <div class="text-caption text-grey-7">Joints</div>
                        <div class="text-body1">
                            {{ shownState.joints?.name?.length || 0 }}
                        </div>
                    </div>
                    <div class="col-6">
                        <div class="text-caption text-grey-7">Contacts</div>
                        <div class="text-body1">
                            {{ shownState.contacts?.length || 0 }}
                        </div>
                    </div>
                </div>
            </div>
            <template #footer>
                <TopicScrubber
                    :timeline="timeline"
                    :messages="messages"
                    :position="cursor.position.value"
                    :current="cursor.current.value"
                    :is-pending="cursor.isPending.value"
                    :is-unavailable="cursor.isUnavailable.value"
                    unit="State"
                    playable
                    :is-playing="cursor.isPlaying.value"
                    @seek="cursor.seek"
                    @toggle-play="cursor.togglePlay"
                />
            </template>
        </ViewerLayout>
    </div>
</template>

<script setup lang="ts">
import type { RangeRequest } from 'src/composables/use-rosmsg-preview';
import { computed } from 'vue';
import ViewerLayout from './common/viewer-layout.vue';
import PendingOverlay from './timeline/pending-overlay.vue';
import TopicScrubber from './timeline/topic-scrubber.vue';
import type { TimedMessage, TopicTimeline } from './timeline/topic-timeline';
import { useFrameCursor } from './timeline/use-frame-cursor';

const properties = defineProps<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    messages: any[];
    totalCount: number;
    topicName: string;
    timeline: TopicTimeline;
    isLoading?: boolean;
}>();

const emit = defineEmits<{ 'load-range': [request: RangeRequest] }>();

const cursor = useFrameCursor({
    messages: () => properties.messages as TimedMessage[],
    timeline: () => properties.timeline,
    isLoading: () => properties.isLoading,
    load: (request) => {
        emit('load-range', request);
    },
    retain: 2000,
    ahead: 20,
    playInterval: 100,
});

// eslint-disable-next-line @typescript-eslint/no-unsafe-return
const shownState = computed(() => cursor.current.value?.data);
</script>

<style scoped>
/* No styles needed */
</style>
