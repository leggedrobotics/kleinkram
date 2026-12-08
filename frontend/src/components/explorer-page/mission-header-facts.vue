<template>
    <dl class="mission-header__facts">
        <div class="mission-header__fact">
            <dt>Recorded</dt>
            <dd>
                <app-timestamp-range
                    :start="mission.recordingStartDate"
                    :end="mission.recordingEndDate"
                    with-times
                    :unknown-reason="NO_MISSION_RECORDING_REASON"
                />
            </dd>
        </div>
        <div class="mission-header__fact">
            <dt>Created</dt>
            <dd>
                <app-timestamp :value="mission.createdAt" />
                <span class="mission-header__secondary">
                    by {{ mission.creator.name }}
                </span>
            </dd>
        </div>
        <div class="mission-header__fact">
            <dt>Files</dt>
            <dd>
                {{ mission.filesCount }}
                <span class="mission-header__secondary">
                    · {{ formatSize(mission.size) }}
                </span>
            </dd>
        </div>
    </dl>
</template>

<script setup lang="ts">
import type { FlatMissionDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import AppTimestampRange from 'components/common/app-timestamp-range.vue';
import AppTimestamp from 'components/common/app-timestamp.vue';
import { formatSize } from 'src/services/general-formatting';
import { NO_MISSION_RECORDING_REASON } from 'src/services/recording-time';

defineProps<{ mission: FlatMissionDto }>();
</script>

<style scoped>
/* styled like the facts of the file header */
.mission-header__facts {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 32px;
    margin: 0;
}

.mission-header__fact dt {
    margin-bottom: 2px;
    color: #6f6f6f; /* $text-placeholder */
    font-size: 12px;
}

.mission-header__fact dd {
    margin: 0;
    color: #161616;
    font-size: 14px;
    white-space: nowrap;
}

.mission-header__secondary {
    color: #525252; /* $text-secondary */
}

@media (max-width: 599px) {
    .mission-header__fact dd {
        white-space: normal;
        overflow-wrap: anywhere;
    }
}
</style>
