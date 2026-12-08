<template>
    <q-btn
        v-if="access"
        unelevated
        no-caps
        dense
        class="bg-grey-2 text-grey-9 q-px-sm my-access-chip"
        :aria-label="`Your access: ${level}`"
    >
        <q-icon name="sym_o_key" size="14px" class="q-mr-xs" />
        {{ level }}
        <q-icon name="sym_o_expand_more" size="14px" class="q-ml-xs" />

        <q-menu anchor="bottom left" self="top left" :offset="[0, 6]">
            <div class="my-access">
                <div class="my-access__title">Your access: {{ level }}</div>

                <div class="my-access__scale">
                    <span
                        v-for="right in scale"
                        :key="right"
                        :class="{
                            'my-access__step--on': access.rights >= right,
                        }"
                        class="my-access__step"
                    >
                        {{ rightsLabel(right) }}
                    </span>
                </div>

                <div class="my-access__sources">
                    <div v-if="access.isAdmin"><b>Admin</b> · system admin</div>
                    <div
                        v-for="source in access.sources"
                        :key="`${source.scope}-${source.accessGroupUuid}`"
                    >
                        <b>{{ rightsLabel(source.rights) }}</b>
                        · {{ sourceName(source) }}
                        <span v-if="missionUuid && source.scope === 'mission'">
                            on this mission
                        </span>
                        <span v-if="untilLabel(source)" class="text-grey-7">
                            · {{ untilLabel(source) }}
                        </span>
                    </div>
                </div>

                <div v-if="canReadProjectAccess" class="my-access__footer">
                    <q-btn
                        v-close-popup
                        flat
                        dense
                        no-caps
                        :label="accessListLabel"
                        class="text-link-primary q-px-xs my-access__link"
                        @click="showAllAccess"
                    />
                </div>
            </div>
        </q-menu>
    </q-btn>
</template>

<script setup lang="ts">
import { AccessGroupRights } from '@kleinkram/shared';
import {
    rightsLabel,
    sourceName,
    untilLabel,
} from 'components/my-access/my-access-labels';
import { useQuasar } from 'quasar';
import ModifyAccessRightsDialog from 'src/dialogs/modify-access-rights-dialog.vue';
import {
    canDeleteProject,
    useMyAccess,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { computed, toRef } from 'vue';

const props = defineProps<{
    projectUuid: string | undefined;
    /** On a mission page: the rights on the mission, project grants included */
    missionUuid?: string | undefined;
}>();

const $q = useQuasar();

const { data: access } = useMyAccess(
    toRef(props, 'projectUuid'),
    toRef(props, 'missionUuid'),
);

const scale = [
    AccessGroupRights.READ,
    AccessGroupRights.CREATE,
    AccessGroupRights.WRITE,
    AccessGroupRights.DELETE,
    AccessGroupRights._ADMIN,
];

const level = computed(() =>
    access.value ? rightsLabel(access.value.rights) : '',
);

/**
 * The access list belongs to the project, so it takes rights on the project:
 * a grant on the mission alone does not show it.
 */
const canReadProjectAccess = computed(
    () =>
        access.value?.isAdmin === true ||
        access.value?.sources.some((source) => source.scope === 'project') ===
            true,
);

const { data: permissions } = usePermissionsQuery();

/** Named like the project menu entry for those who can change the list */
const accessListLabel = computed(() =>
    canDeleteProject(props.projectUuid, permissions.value)
        ? 'Manage access'
        : 'Show all access',
);

const showAllAccess = (): void => {
    if (!props.projectUuid) return;
    $q.dialog({
        component: ModifyAccessRightsDialog,
        componentProps: { projectUuid: props.projectUuid },
    });
};
</script>

<style scoped>
/* the same size as the metadata chip next to the mission name */
.my-access-chip {
    font-size: 12px;
    font-weight: 500;
    border-radius: 4px;
    min-height: 24px;
    padding-top: 2px;
    padding-bottom: 2px;
}

.my-access {
    width: 340px;
    padding: 12px 14px;
    font-size: 13px;
}

.my-access__title {
    font-weight: 500;
}

.my-access__scale {
    display: flex;
    gap: 4px;
    margin: 8px 0 10px;
}

.my-access__step {
    flex: 1;
    padding: 3px 0;
    border-radius: 3px;
    background: #f4f4f4; /* $layer */
    color: #8d8d8d;
    font-size: 11px;
    text-align: center;
}

.my-access__step--on {
    background: #d0e2ff; /* blue 20 */
    color: #0043ce; /* blue 70 */
    font-weight: 500;
}

.my-access__sources {
    color: #525252;
    line-height: 1.6;
}

.my-access__sources b {
    color: #161616;
    font-weight: 500;
}

.my-access__footer {
    margin-top: 10px;
    padding-top: 4px;
    border-top: 1px solid #e0e0e0; /* $border-subtle */
    font-weight: 500;
}

/* a link in looks, a button for the keyboard */
.my-access__link {
    font-size: 13px;
    margin-left: -4px;
    font-weight: 500;
}
</style>
