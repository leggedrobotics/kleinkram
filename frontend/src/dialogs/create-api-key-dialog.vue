<template>
    <base-dialog
        ref="dialogRef"
        v-model:error="errorMessage"
        :busy="running"
        :dirty="created ? !copied : isDirty"
        :close-question="created && !copied ? closeQuestion : undefined"
        :hide-cancel="!!created"
        :submit-disabled="running || !!created"
        @submit="submit"
    >
        <template #title>{{ title }}</template>
        <template v-if="subtitle" #subtitle>{{ subtitle }}</template>

        <template #content>
            <div v-if="created" class="api-key-dialog">
                <div class="api-key-dialog__warning" role="status">
                    <q-icon name="sym_o_warning" size="20px" />
                    <span>Copy the key now. It is shown only once.</span>
                </div>
                <q-input
                    :model-value="created.key"
                    outlined
                    dense
                    readonly
                    aria-label="API key"
                    input-class="api-key-dialog__mono"
                >
                    <template #append>
                        <q-btn
                            flat
                            dense
                            no-caps
                            icon="sym_o_content_copy"
                            :label="copied ? 'Copied' : 'Copy'"
                            @click="copyKey"
                        />
                    </template>
                </q-input>
                <div>
                    <div class="api-key-dialog__label">Use with the CLI</div>
                    <div class="api-key-dialog__command">
                        <code class="api-key-dialog__mono">{{
                            loginCommand
                        }}</code>
                        <q-btn
                            flat
                            dense
                            round
                            size="sm"
                            icon="sym_o_content_copy"
                            aria-label="Copy command"
                            @click="copyCommand"
                        />
                    </div>
                </div>
                <div class="api-key-dialog__hint">
                    {{ summary(created.apiKey) }}
                </div>
            </div>

            <div v-else class="api-key-dialog">
                <p v-if="regenerate" class="q-ma-none">
                    <template
                        v-if="regenerate.status === PersonalApiKeyStatus.ACTIVE"
                    >
                        The current key stops working at once.
                    </template>
                    The new key keeps the name, access and permission:
                    {{ summaryWithoutExpiry(regenerate) }}.
                </p>
                <div v-if="!regenerate">
                    <div class="api-key-dialog__label">Name</div>
                    <q-input
                        ref="nameInput"
                        v-model="name"
                        outlined
                        dense
                        autofocus
                        maxlength="100"
                        aria-label="Name"
                        placeholder="e.g. upload script on lab PC"
                        :error="showErrors.name && nameMissing"
                        error-message="Enter a name"
                        no-error-icon
                        hide-bottom-space
                        @blur="onNameBlur"
                    />
                    <div v-if="nameTaken" class="api-key-dialog__hint">
                        You already have a key with this name.
                    </div>
                </div>

                <div>
                    <div class="api-key-dialog__label">Expires</div>
                    <div class="row q-gutter-sm">
                        <q-btn
                            v-for="option in expiryOptions"
                            :key="option.value"
                            :label="option.label"
                            :icon="option.icon"
                            flat
                            dense
                            no-caps
                            class="button-border q-px-sm"
                            :class="
                                expiry === option.value
                                    ? 'bg-button-secondary text-white'
                                    : 'bg-grey-2 text-grey-8'
                            "
                            :aria-pressed="
                                expiry === option.value ? 'true' : 'false'
                            "
                            @click="() => (expiry = option.value)"
                        />
                    </div>
                    <q-input
                        v-if="expiry === 'custom'"
                        ref="dateInput"
                        v-model="customDate"
                        class="q-mt-sm"
                        style="max-width: 200px"
                        no-error-icon
                        :error="showErrors.date && !expiresAt"
                        aria-label="Expiry date"
                        outlined
                        dense
                        mask="##.##.####"
                        placeholder="DD.MM.YYYY"
                        hide-bottom-space
                    >
                        <template #append>
                            <q-icon
                                name="sym_o_event"
                                class="cursor-pointer"
                                aria-label="Pick a date"
                                role="img"
                            >
                                <q-popup-proxy
                                    cover
                                    transition-show="scale"
                                    transition-hide="scale"
                                >
                                    <q-date
                                        v-model="customDate"
                                        mask="DD.MM.YYYY"
                                        color="button-primary"
                                        :options="isPickableDay"
                                    >
                                        <div class="row justify-end">
                                            <q-btn
                                                v-close-popup
                                                flat
                                                no-caps
                                                label="Close"
                                                class="text-button-primary"
                                            />
                                        </div>
                                    </q-date>
                                </q-popup-proxy>
                            </q-icon>
                        </template>
                    </q-input>
                    <div class="api-key-dialog__hint">
                        {{ expiryHint }}
                    </div>
                </div>

                <template v-if="!regenerate">
                    <div>
                        <div class="api-key-dialog__label">Access</div>
                        <q-option-group
                            v-model="scope"
                            :options="scopeOptions"
                            type="radio"
                            dense
                        />
                        <q-select
                            v-if="scope === 'selected'"
                            ref="scopeSelect"
                            v-model="selected"
                            :error="showErrors.selected && noneSelected"
                            error-message="Pick at least one project or mission"
                            no-error-icon
                            hide-bottom-space
                            class="q-mt-sm q-ml-lg"
                            :options="pickerOptions"
                            multiple
                            use-input
                            use-chips
                            outlined
                            dense
                            label="Projects and missions"
                            :max-values="API_KEY_MAX_SCOPE_ENTRIES"
                            :loading="searching"
                            input-debounce="250"
                            @filter="search"
                        >
                            <template #option="scope">
                                <q-item v-bind="scope.itemProps">
                                    <q-item-section avatar>
                                        <q-icon :name="scope.opt.icon" />
                                    </q-item-section>
                                    <q-item-section>
                                        <q-item-label>
                                            {{ scope.opt.label }}
                                        </q-item-label>
                                        <q-item-label
                                            v-if="scope.opt.caption"
                                            caption
                                        >
                                            {{ scope.opt.caption }}
                                        </q-item-label>
                                    </q-item-section>
                                </q-item>
                            </template>
                            <template #selected-item="chip">
                                <q-chip
                                    dense
                                    removable
                                    :icon="chip.opt.icon"
                                    @remove="
                                        () => chip.removeAtIndex(chip.index)
                                    "
                                >
                                    {{ chip.opt.label }}
                                </q-chip>
                            </template>
                            <template v-if="moreThanShown" #after-options>
                                <q-item dense>
                                    <q-item-section class="text-grey-8">
                                        Type to search for more
                                    </q-item-section>
                                </q-item>
                            </template>
                            <template #no-option>
                                <q-item>
                                    <q-item-section class="text-grey-8">
                                        Type a project or mission name, or
                                        project/mission
                                    </q-item-section>
                                </q-item>
                            </template>
                        </q-select>
                    </div>

                    <div>
                        <div class="api-key-dialog__label">Permission</div>
                        <q-btn-toggle
                            v-model="rights"
                            no-caps
                            unelevated
                            toggle-color="button-secondary"
                            color="grey-2"
                            text-color="grey-8"
                            class="button-border"
                            :options="rightsOptions"
                        />
                        <div class="api-key-dialog__hint">
                            {{ rightsHint[rights] }} Never more than your own
                            rights.
                        </div>
                    </div>
                </template>
            </div>
        </template>

        <template #actions>
            <dialog-action v-if="created" label="Done" @click="done" />
            <dialog-action
                v-else
                :label="regenerate ? 'Regenerate API key' : 'Create API key'"
                :loading="running"
                @click="submit"
            />
        </template>
    </base-dialog>
</template>

<script setup lang="ts">
import type { MissionsDto } from '@kleinkram/api-dto/types/mission/mission.dto';
import type {
    CreatedPersonalApiKeyDto,
    PersonalApiKeyDto,
} from '@kleinkram/api-dto/types/user/personal-api-key.dto';
import {
    AccessGroupRights,
    API_KEY_MAX_LIFETIME_DAYS,
    API_KEY_MAX_SCOPE_ENTRIES,
    PersonalApiKeyStatus,
} from '@kleinkram/shared';
import DialogAction from 'components/common/dialog-action.vue';
import type { QInput, QSelect } from 'quasar';
import { copyToClipboard, useDialogPluginComponent } from 'quasar';
import { useDialogAction } from 'src/composables/use-dialog-action';
import BaseDialog from 'src/dialogs/base-dialog.vue';
import {
    apiKeyAccessLabel,
    apiKeyRightsLabel,
    apiKeySummary as summary,
} from 'src/services/api-key-labels';
import type { ApiKeyScopeTarget } from 'src/services/api-key-scope';
import { formatDay } from 'src/services/date-formating';
import { notify } from 'src/services/notify';
import {
    createPersonalApiKey,
    regeneratePersonalApiKey,
} from 'src/services/queries/api-key';
import {
    missionsMatching,
    recentMissions,
    searchMissions,
} from 'src/services/queries/mission';
import { filteredProjects } from 'src/services/queries/project';
import { computed, nextTick, reactive, ref, watch } from 'vue';

/**
 * Creates a personal API key, or regenerates the key `regenerate`, and then
 * shows the new key once.
 */
const {
    regenerate,
    takenNames = [],
    scopeTo,
} = defineProps<{
    // eslint-disable-next-line vue/require-default-prop
    regenerate?: PersonalApiKeyDto;
    /** Names of the user's active keys, to point out a repeated name. */
    takenNames?: string[];
    /** The project or mission page the dialog was opened from. */
    // eslint-disable-next-line vue/require-default-prop
    scopeTo?: ApiKeyScopeTarget;
}>();

defineEmits([...useDialogPluginComponent.emits]);

const { dialogRef, onDialogOK } = useDialogPluginComponent();

const DAY_MS = 24 * 60 * 60 * 1000;

const created = ref<CreatedPersonalApiKeyDto | undefined>(undefined);
const done = (): void => {
    onDialogOK(created.value);
};
const copied = ref(false);

const title = computed(() => {
    if (created.value) return 'API key created';
    return regenerate ? 'Regenerate API key' : 'Create API key';
});
const subtitle = computed(() =>
    created.value ? created.value.apiKey.name : regenerate?.name,
);

const closeQuestion = {
    title: 'Close without copying the key?',
    message:
        'The key cannot be shown again. Without it, regenerate the key to get a new one.',
    okLabel: 'Close',
    cancelLabel: 'Back to the key',
};

const name = ref('');

type Expiry = '7' | '30' | '60' | '90' | 'custom';
const expiryOptions: { label: string; value: Expiry; icon?: string }[] = [
    { label: '7 days', value: '7' },
    { label: '30 days', value: '30' },
    { label: '60 days', value: '60' },
    { label: '90 days', value: '90' },
    { label: 'Custom', value: 'custom', icon: 'sym_o_date_range' },
];
const expiry = ref<Expiry>('30');
const customDate = ref('');

const startOfToday = (): Date => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return today;
};

/** The last day a key may expire on, counted like the server does. */
const lastDay = (): Date =>
    new Date(startOfToday().getTime() + API_KEY_MAX_LIFETIME_DAYS * DAY_MS);

const isPickableDay = (day: string): boolean => {
    // q-date passes YYYY/MM/DD
    const date = new Date(day.replaceAll('/', '-') + 'T00:00:00');
    return date > startOfToday() && date <= lastDay();
};

/** The end of the chosen day, or undefined for an invalid custom date. */
const expiresAt = computed<Date | undefined>(() => {
    if (expiry.value !== 'custom') {
        const date = new Date(Date.now() + Number(expiry.value) * DAY_MS);
        date.setHours(23, 59, 59, 0);
        return date;
    }
    const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(customDate.value);
    if (!match) return;
    const date = new Date(
        Number(match[3]),
        Number(match[2]) - 1,
        Number(match[1]),
        23,
        59,
        59,
    );
    if (date.getDate() !== Number(match[1])) return;
    if (date <= new Date() || date > new Date(lastDay().getTime() + DAY_MS)) {
        return;
    }
    return date;
});

const expiryHint = computed(() => {
    if (expiresAt.value) {
        return `Expires ${formatDay(expiresAt.value)}`;
    }
    return `Pick a day within the next ${API_KEY_MAX_LIFETIME_DAYS.toString()} days.`;
});

const scopeOptions = [
    { label: 'All projects', value: 'all' },
    { label: 'Selected projects and missions', value: 'selected' },
];
const scope = ref<'all' | 'selected'>('selected');

const projectOption = (project: {
    uuid: string;
    name: string;
}): PickerOption => ({
    label: project.name,
    caption: 'Project',
    value: project.uuid,
    kind: 'project',
    icon: 'sym_o_box',
});

const missionOption = (mission: {
    uuid: string;
    name: string;
    project: { name: string };
}): PickerOption => ({
    label: mission.name,
    caption: `Mission in ${mission.project.name}`,
    value: mission.uuid,
    kind: 'mission',
    icon: 'sym_o_explore',
});

interface PickerOption {
    label: string;
    caption?: string;
    value: string;
    kind: 'project' | 'mission';
    icon: string;
}
const initialSelection = (): PickerOption[] => {
    if (!scopeTo) return [];
    return [
        scopeTo.kind === 'project'
            ? projectOption(scopeTo)
            : missionOption({
                  uuid: scopeTo.uuid,
                  name: scopeTo.name,
                  project: { name: scopeTo.projectName },
              }),
    ];
};
const selected = ref<PickerOption[]>(initialSelection());
const pickerOptions = ref<PickerOption[]>([]);
const searching = ref(false);
/** The empty-input list leaves out some projects or missions. */
const moreThanShown = ref(false);

const SEARCH_TAKE = 10;
const DEFAULT_TAKE = 20;
const noProjects = { data: [] as { uuid: string; name: string }[] };

const uniqueMissions = (
    lists: MissionsDto[],
): { data: MissionsDto['data'] } => {
    const seen = new Set<string>();
    const data = lists
        .flatMap((list) => list.data)
        .filter((mission) => {
            if (seen.has(mission.uuid)) return false;
            seen.add(mission.uuid);
            return true;
        });
    return { data: data.slice(0, SEARCH_TAKE) };
};

/**
 * Projects and missions for a search term. `project/mission` narrows to the
 * missions of matching projects, like `klein key create -m`; a plain term
 * also lists the missions of the projects it matches.
 */
const searchScope = (
    term: string,
): [
    Promise<{ data: { uuid: string; name: string }[] }>,
    Promise<{ data: MissionsDto['data'] }>,
] => {
    const slash = term.indexOf('/');
    if (slash !== -1) {
        const projectTerm = term.slice(0, slash).trim();
        const missionTerm = term.slice(slash + 1).trim();
        return [
            Promise.resolve(noProjects),
            missionsMatching(
                `*${projectTerm}*`,
                missionTerm === '' ? undefined : `*${missionTerm}*`,
                SEARCH_TAKE,
            ).then((missions) => uniqueMissions([missions])),
        ];
    }
    const pattern = `*${term}*`;
    return [
        filteredProjects(SEARCH_TAKE, 0, 'name', false, { name: pattern }),
        Promise.all([
            searchMissions(term, SEARCH_TAKE),
            missionsMatching(pattern, undefined, SEARCH_TAKE),
        ]).then((lists) => uniqueMissions(lists)),
    ];
};

/**
 * Projects first, then the newest missions, so that a user with a few projects
 * can pick without typing; everything else is found by search.
 */
const defaultScope = async (): Promise<{
    options: PickerOption[];
    truncated: boolean;
}> => {
    const [projects, missions] = await Promise.all([
        filteredProjects(DEFAULT_TAKE, 0, 'name', false),
        recentMissions(DEFAULT_TAKE),
    ]);
    const options = [
        ...projects.data.map((project) => projectOption(project)),
        ...missions.data.map((mission) => missionOption(mission)),
    ];
    return {
        options: options.slice(0, DEFAULT_TAKE),
        truncated: projects.count + missions.count > DEFAULT_TAKE,
    };
};

const search = (
    term: string,
    update: (callback: () => void) => void,
    abort: () => void,
): void => {
    const trimmed = term.trim();
    searching.value = true;
    const request =
        trimmed === ''
            ? defaultScope()
            : Promise.all(searchScope(trimmed)).then(
                  ([projects, missions]) => ({
                      options: [
                          ...projects.data.map((project) =>
                              projectOption(project),
                          ),
                          ...missions.data.map((mission) =>
                              missionOption(mission),
                          ),
                      ],
                      truncated: false,
                  }),
              );
    request
        .then(({ options, truncated }) => {
            update(() => {
                pickerOptions.value = options;
                moreThanShown.value = truncated;
            });
        })
        .catch(() => {
            abort();
        })
        .finally(() => {
            searching.value = false;
        });
};

const rightsOptions = [
    { label: 'Read', value: AccessGroupRights.READ },
    { label: 'Create', value: AccessGroupRights.CREATE },
    { label: 'Write', value: AccessGroupRights.WRITE },
    { label: 'Delete', value: AccessGroupRights.DELETE },
];
const rights = ref<AccessGroupRights>(AccessGroupRights.READ);
const rightsHint: Partial<Record<AccessGroupRights, string>> = {
    [AccessGroupRights.READ]: 'View and download.',
    [AccessGroupRights.CREATE]: 'Also upload new files and create missions.',
    [AccessGroupRights.WRITE]: 'Also edit files, missions and metadata.',
    [AccessGroupRights.DELETE]: 'Also delete.',
};

const isDirty = computed(
    () =>
        name.value !== '' ||
        selected.value.map((option) => option.value).join(',') !==
            initialSelection()
                .map((option) => option.value)
                .join(',') ||
        expiry.value !== '30' ||
        rights.value !== AccessGroupRights.READ,
);

const nameTaken = computed(() => {
    const wanted = name.value.trim().toLowerCase();
    return (
        wanted !== '' &&
        takenNames.some((taken) => taken.toLowerCase() === wanted)
    );
});

const summaryWithoutExpiry = (key: PersonalApiKeyDto): string =>
    `${apiKeyRightsLabel(key)} · ${apiKeyAccessLabel(key)}`;

const nameMissing = computed(() => !regenerate && name.value.trim() === '');
const noneSelected = computed(
    () =>
        !regenerate &&
        scope.value === 'selected' &&
        selected.value.length === 0,
);

// A field shows its error once it was left or the form was submitted, and
// from then on updates as the user types.
const showErrors = reactive({ name: false, date: false, selected: false });
const onNameBlur = (): void => {
    showErrors.name = true;
};

const nameInput = ref<QInput>();
const dateInput = ref<QInput>();
const scopeSelect = ref<QSelect>();

watch(scope, async (value) => {
    if (value !== 'selected') return;
    await nextTick();
    scopeSelect.value?.focus();
});

/** Shows every error and focuses the first field that needs a fix. */
const validate = (): boolean => {
    showErrors.name = true;
    showErrors.date = true;
    showErrors.selected = true;
    if (nameMissing.value) {
        nameInput.value?.focus();
        return false;
    }
    if (!expiresAt.value) {
        dateInput.value?.focus();
        return false;
    }
    if (noneSelected.value) {
        scopeSelect.value?.focus();
        return false;
    }
    return true;
};

const { running, errorMessage, run } = useDialogAction(() => {
    // the dialog stays open to show the key
});

const submit = async (): Promise<void> => {
    const date = expiresAt.value;
    if (created.value || !validate() || !date) return;
    await run(async () => {
        created.value = regenerate
            ? await regeneratePersonalApiKey(regenerate.uuid, date)
            : await createPersonalApiKey({
                  name: name.value.trim(),
                  expiresAt: date,
                  allProjects: scope.value === 'all',
                  projectUuids:
                      scope.value === 'all'
                          ? []
                          : selected.value
                                .filter((option) => option.kind === 'project')
                                .map((option) => option.value),
                  missionUuids:
                      scope.value === 'all'
                          ? []
                          : selected.value
                                .filter((option) => option.kind === 'mission')
                                .map((option) => option.value),
                  rights: rights.value,
              });
    });
};

const loginCommand = computed(() =>
    created.value
        ? `klein login ${globalThis.location.origin} --key ${created.value.key}`
        : '',
);

const copyKey = async (): Promise<void> => {
    if (!created.value) return;
    await copyToClipboard(created.value.key);
    copied.value = true;
    notify.success('API key copied');
};

const copyCommand = async (): Promise<void> => {
    await copyToClipboard(loginCommand.value);
    copied.value = true;
    notify.success('Command copied');
};
</script>

<style scoped>
.api-key-dialog {
    display: flex;
    flex-direction: column;
    gap: 16px;
}

.api-key-dialog__label {
    font-weight: 600;
    margin-bottom: 4px;
}

.api-key-dialog__hint {
    color: #525252;
    font-size: 12px;
    margin-top: 4px;
}

.api-key-dialog__warning {
    align-items: center;
    background: #fcf4d6;
    border-left: 3px solid #f1c21b;
    display: flex;
    gap: 8px;
    padding: 8px 12px;
}

.api-key-dialog__command {
    align-items: center;
    background: #f4f4f4;
    display: flex;
    gap: 8px;
    padding: 4px 4px 4px 8px;
}

.api-key-dialog__command code {
    flex: 1;
    font-size: 12px;
    overflow-wrap: anywhere;
}

:deep(.api-key-dialog__mono),
.api-key-dialog__mono {
    font-family: 'JetBrains Mono', ui-monospace, monospace;
}
</style>
