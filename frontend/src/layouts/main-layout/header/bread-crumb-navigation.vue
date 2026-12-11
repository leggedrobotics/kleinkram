<template>
    <div
        class="bg-default text-grey-8"
        style="margin: 0 calc(-1 * var(--page-gutter)); z-index: 999"
    >
        <q-separator />

        <!-- a trail of only the current page repeats its title: no bar then -->
        <div
            v-if="hasPath"
            class="height-xl flex row no-wrap items-center justify-between scroll-x-nowrap"
            style="padding: 0 var(--page-gutter)"
        >
            <q-breadcrumbs
                gutter="xs"
                class="flex-nowrap"
                active-color="primary"
            >
                <template v-for="crumb in displayCrumbs" :key="crumb?.name">
                    <template v-if="crumb">
                        <q-breadcrumbs-el
                            v-if="isClickable(crumb)"
                            class="breadcrumb-link text-link-primary ellipsis rounded-borders q-px-sm transition-fast"
                            :to="crumb.to"
                            :label="crumb.displayName"
                        >
                            <q-skeleton
                                v-if="crumb.displayName === ''"
                                class="q-mr-md q-mb-sm"
                                style="
                                    width: 160px;
                                    height: 18px;
                                    margin-top: 5px;
                                "
                            />
                            <q-tooltip
                                v-if="crumb.displayName.length > 20"
                                anchor="bottom middle"
                                self="top middle"
                                :offset="[10, 10]"
                            >
                                {{ crumb.displayName }}
                            </q-tooltip>
                        </q-breadcrumbs-el>

                        <q-breadcrumbs-el
                            v-else
                            class="ellipsis q-px-sm"
                            :label="crumb.displayName"
                        >
                            <q-skeleton
                                v-if="crumb.displayName === ''"
                                class="q-mr-md q-mb-sm"
                                style="
                                    width: 160px;
                                    height: 18px;
                                    margin-top: 5px;
                                "
                            />
                            <q-tooltip
                                v-if="crumb.displayName.length > 20"
                                anchor="bottom middle"
                                self="top middle"
                                :offset="[10, 10]"
                            >
                                {{ crumb.displayName }}
                            </q-tooltip>
                        </q-breadcrumbs-el>
                    </template>
                </template>
            </q-breadcrumbs>
            <mission-stepper v-if="$route.name === ROUTES.FILES.routeName" />
            <file-stepper v-else-if="$route.name === ROUTES.FILE.routeName" />
        </div>
        <!--
            Pages without crumbs (e.g. the dashboard) blend into the header. The
            dev warning banner sits right below the header though, so keep the
            separator there: otherwise the content shifts by its height when
            switching between pages with and without crumbs.
        -->
        <q-separator v-if="hasPath || isDevInstance" />
    </div>
</template>

<script setup lang="ts">
import { AccessGroupType } from '@kleinkram/shared';
import FileStepper from 'components/explorer-page/file-stepper.vue';
import MissionStepper from 'components/explorer-page/mission-stepper.vue';
import { useQuasar } from 'quasar';
import { isDevInstance } from 'src/components/banner/dev-instance';
import { useCrumbs } from 'src/hooks/crumbs';
import {
    useAccessGroup,
    useFile,
    useMission,
    useProjectQuery,
} from 'src/hooks/query-hooks';
import {
    useFileUUID,
    useMissionUUID,
    useProjectUUID,
    useUUID,
} from 'src/hooks/router-hooks';
import ROUTES from 'src/router/routes';
import { PageBreadCrumb } from 'src/router/routes-utilities';
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const $q = useQuasar();
const crumbs = useCrumbs();
const route = useRoute();

const projectUuid = useProjectUUID();
const missionUuid = useMissionUUID();
const fileUuid = useFileUUID();
const genericUuid = useUUID();

const { data: project, isError: isProjectError } = useProjectQuery(projectUuid);
const { data: mission, isError: isMissionError } = useMission(missionUuid);
const { data: file, isError: isFileError } = useFile(fileUuid);
const { data: accessGroup, isError: isAccessGroupError } =
    useAccessGroup(genericUuid);

/**
 * Placeholders whose data could not be loaded. Their crumb would wait for a
 * name forever; the page says what went wrong instead.
 */
const failedPlaceholders = computed(() => {
    const failed: string[] = [];
    if (isProjectError.value && !project.value) failed.push(':project_name');
    if (isMissionError.value && !mission.value) failed.push(':mission_name');
    if (isFileError.value && !file.value) failed.push(':file_name');
    if (isAccessGroupError.value && !accessGroup.value)
        failed.push(':group_type', ':access_group_name');
    return failed;
});

/** The index of the first crumb that names something that failed to load. */
const firstFailedIndex = computed(() =>
    crumbs.value.findIndex((crumb) =>
        failedPlaceholders.value.some((placeholder) =>
            crumb.displayName.includes(placeholder),
        ),
    ),
);

const resolvedCrumbs = computed(() => {
    const tab = route.params.tab as string | undefined;
    const TAB_NAMES: Record<string, string> = {
        runs: 'Executions',
        triggers: 'Triggers',
    };
    const tabName = TAB_NAMES[tab ?? ''] ?? 'Templates';
    const accessGroupsTab = route.query.tab === 'users' ? 'Users' : 'Groups';

    let _crumbs = crumbs.value.map((crumb: PageBreadCrumb) => {
        return {
            to: crumb.to
                ?.replace(':projectUuid', projectUuid.value ?? 'undefined')
                .replace(':missionUuid', missionUuid.value ?? 'undefined')
                .replace(':file_uuid', fileUuid.value ?? '')
                .replace(
                    ':group_type_tab',
                    accessGroup.value?.type === AccessGroupType.PRIMARY
                        ? 'users'
                        : 'groups',
                ),
            displayName: crumb.displayName
                .replace(':project_name', project.value?.name ?? '')
                .replace(':mission_name', mission.value?.name ?? '')
                .replace(':file_name', file.value?.filename ?? '')
                .replace(':access_groups_tab', accessGroupsTab)
                .replace(
                    ':group_type',
                    accessGroup.value?.type === AccessGroupType.PRIMARY
                        ? 'Users'
                        : 'Groups',
                )
                .replace(':access_group_name', accessGroup.value?.name ?? '')
                .replace(':tab_name', tabName),
            name: crumb.name,
        } as PageBreadCrumb;
    });

    // keep only the way back to what could be loaded
    if (firstFailedIndex.value !== -1)
        _crumbs = _crumbs.slice(0, firstFailedIndex.value);

    // remove crumbs with undefined values in to
    const firstUndefinedIndex = _crumbs.findIndex((crumb: PageBreadCrumb) =>
        crumb.to?.includes('undefined'),
    );
    _crumbs =
        firstUndefinedIndex === -1
            ? _crumbs
            : _crumbs.slice(0, firstUndefinedIndex);

    // remove link of crumb if it is the only crumb, unless it is the way back
    // from a page that failed to load
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (_crumbs?.length === 1 && firstFailedIndex.value === -1) {
        // @ts-ignore
        _crumbs[0].to = undefined;
    }

    return _crumbs;
});

const displayCrumbs = computed(() => {
    const _crumbs = resolvedCrumbs.value;

    if ($q.screen.gt.sm) {
        return _crumbs;
    }

    // after a failed load the trail ends with the way back
    if (firstFailedIndex.value !== -1) return _crumbs.slice(-1);

    if (_crumbs.length >= 2) {
        return [_crumbs.at(-2)];
    }

    return [];
});

const isClickable = (crumb: PageBreadCrumb): boolean => {
    return crumb.to !== undefined;
};

/**
 * whether the trail leads somewhere, i.e. has more than the current page, or
 * back from a page that failed to load
 */
const hasPath = computed(
    () =>
        resolvedCrumbs.value.length > 1 ||
        (firstFailedIndex.value !== -1 && resolvedCrumbs.value.length > 0),
);
</script>

<style lang="scss" scoped>
.breadcrumb-link {
    transition: background-color 0.2s ease;

    &:hover {
        background-color: #e3f2fd;
    }
}
</style>
