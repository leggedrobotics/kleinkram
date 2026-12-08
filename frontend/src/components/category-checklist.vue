<template>
    <div class="category-checklist">
        <q-input
            v-if="allCategories.length > FILTER_FROM"
            v-model="filter"
            type="search"
            dense
            outlined
            clearable
            placeholder="Filter categories"
            aria-label="Filter categories"
            class="category-checklist__filter"
        >
            <template #prepend>
                <q-icon name="sym_o_search" />
            </template>
        </q-input>

        <div
            v-if="allCategories.length === 0 && !isLoading"
            class="category-checklist__empty"
        >
            No categories in this project yet.
        </div>
        <div
            v-else-if="visibleCategories.length === 0 && !isLoading"
            class="category-checklist__empty"
        >
            No category matches “{{ filter }}”.
        </div>

        <div v-else role="group" aria-label="Categories" class="column">
            <label
                v-for="category in visibleCategories"
                :key="category.uuid"
                class="category-check"
                :class="{
                    'category-check--selected': isSelected(category),
                }"
            >
                <q-checkbox
                    :model-value="isSelected(category)"
                    dense
                    color="button-primary"
                    class="category-check__box"
                    @update:model-value="() => toggle(category)"
                />
                <span class="category-check__text">
                    <span class="category-check__name">
                        <span
                            class="category-check__swatch"
                            :style="{
                                backgroundColor: categoryTagStyle(category.uuid)
                                    .backgroundColor,
                            }"
                            aria-hidden="true"
                        />
                        {{ category.name }}
                    </span>
                    <span
                        v-if="category.description"
                        class="category-check__description"
                    >
                        {{ category.description }}
                    </span>
                </span>
            </label>
        </div>

        <form
            v-if="creatingForm"
            class="category-checklist__new"
            @submit.prevent="submitNew"
        >
            <q-input
                ref="newNameInput"
                v-model="newName"
                dense
                outlined
                autofocus
                placeholder="Category name"
                aria-label="New category name"
                :error="newNameError !== ''"
                :error-message="newNameError"
                no-error-icon
                class="col"
                @keydown.esc.stop="closeNew"
                @keydown.enter.prevent.stop="submitNew"
            />
            <q-btn
                type="submit"
                flat
                no-caps
                label="Create"
                class="bg-button-secondary text-on-color"
                :loading="isCreating"
            />
            <q-btn
                flat
                no-caps
                label="Cancel"
                class="button-border"
                @click="closeNew"
            />
        </form>

        <div
            v-if="(canCreate && !creatingForm) || canManage"
            class="category-checklist__links"
        >
            <q-btn
                v-if="canCreate && !creatingForm"
                flat
                no-caps
                dense
                icon="sym_o_add"
                label="New category"
                class="category-checklist__link"
                @click="openNew"
            />
            <q-btn
                v-if="canManage"
                flat
                no-caps
                dense
                icon="sym_o_tune"
                label="Manage categories"
                class="category-checklist__link"
                @click="openManager"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * Picks the categories of a file: every category of the project is listed
 * with its description, so the choices are visible without opening a menu.
 */
import type { CategoryDto } from '@kleinkram/api-dto/types/category.dto';
import { useMutation, useQueryClient } from '@tanstack/vue-query';
import { useQuasar } from 'quasar';
import ManageCategoriesDialog from 'src/dialogs/manage-categories-dialog.vue';
import {
    canCreateMission,
    canModifyProject,
    useCategories,
    usePermissionsQuery,
} from 'src/hooks/query-hooks';
import { getErrorMessage } from 'src/services/error-handling';
import { categoryTagStyle } from 'src/services/generic';
import { createCategory } from 'src/services/mutations/categories';
import { computed, ref, watch } from 'vue';

/** a short list is scanned faster than it is filtered */
const FILTER_FROM = 8;
/** the shortest name the server accepts */
const MIN_NAME_LENGTH = 2;

const { selected, projectUuid } = defineProps<{
    selected: CategoryDto[];
    projectUuid: string;
}>();

// `update:creating`: a new category is being created and is not in
// `selected` yet, so the parent must not save in the meantime
const emit = defineEmits(['update:selected', 'update:creating']);

const $q = useQuasar();
const queryClient = useQueryClient();
const { data: permissions } = usePermissionsQuery();

const noServerFilter = ref('');
const { data: categoryData, isLoading } = useCategories(
    projectUuid,
    noServerFilter,
);
const allCategories = computed(() => categoryData.value?.data ?? []);

const filter = ref<string | null>('');
const visibleCategories = computed(() => {
    const query = (filter.value ?? '').trim().toLowerCase();
    return allCategories.value.filter((category) =>
        category.name.toLowerCase().includes(query),
    );
});

/** creating a category needs CREATE on the project, like a mission */
const canCreate = computed(() =>
    canCreateMission(projectUuid, permissions.value),
);
/** descriptions are edited with WRITE on the project */
const canManage = computed(() =>
    canModifyProject(projectUuid, permissions.value),
);

const isSelected = (category: CategoryDto): boolean =>
    selected.some((item) => item.uuid === category.uuid);

const toggle = (category: CategoryDto): void => {
    emit(
        'update:selected',
        isSelected(category)
            ? selected.filter((item) => item.uuid !== category.uuid)
            : [...selected, category],
    );
};

const creatingForm = ref(false);
const newName = ref('');
const newNameError = ref('');

const openNew = (): void => {
    creatingForm.value = true;
    newName.value = filter.value ?? '';
    newNameError.value = '';
};
const closeNew = (): void => {
    creatingForm.value = false;
    newName.value = '';
    newNameError.value = '';
};

// Several categories can be created at once; the mutation's own `isPending`
// only follows the latest call, so the running ones are counted.
const pendingCreations = ref(0);
const isCreating = computed(() => pendingCreations.value > 0);
const { mutate: create } = useMutation({
    mutationFn: (name: string) =>
        createCategory(name, projectUuid) as Promise<CategoryDto>,
    onMutate: () => {
        pendingCreations.value++;
    },
    onSettled: () => {
        pendingCreations.value--;
    },
    onSuccess: async (category: CategoryDto) => {
        emit('update:selected', [...selected, category]);
        closeNew();
        await queryClient.invalidateQueries({
            predicate: (query) => query.queryKey[0] === 'categories',
        });
    },
    onError: (error: Error) => {
        newNameError.value = getErrorMessage(error);
    },
});

watch(isCreating, (creating) => {
    emit('update:creating', creating);
});

const submitNew = (): void => {
    const name = newName.value.trim();
    if (name.length < MIN_NAME_LENGTH) {
        newNameError.value = `At least ${String(MIN_NAME_LENGTH)} characters`;
        return;
    }
    // a project can hold names that differ only in case; the exact one wins
    const existing =
        allCategories.value.find((category) => category.name === name) ??
        allCategories.value.find(
            (category) => category.name.toLowerCase() === name.toLowerCase(),
        );
    if (existing) {
        if (!isSelected(existing)) toggle(existing);
        closeNew();
        return;
    }
    create(name);
};

const openManager = (): void => {
    $q.dialog({
        component: ManageCategoriesDialog,
        componentProps: { projectUuid },
    });
};
</script>

<style scoped>
.category-checklist {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.category-checklist__filter {
    margin-bottom: 8px;
}

.category-checklist__empty {
    padding: 16px 0;
    color: #525252;
}

.category-check {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 10px 12px;
    border-radius: 4px;
    cursor: pointer;
}

.category-check:hover {
    background: #f4f4f4;
}

.category-check--selected,
.category-check--selected:hover {
    background: #edf5ff;
}

.category-check__box {
    flex: none;
    margin-top: 1px;
}

.category-check__text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.category-check__name {
    display: inline-flex;
    gap: 8px;
    align-items: center;
    color: #161616;
    font-weight: 500;
}

.category-check__swatch {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
}

.category-check__description {
    color: #525252;
    font-size: 0.8125rem;
    line-height: 1.25rem;
    overflow-wrap: anywhere;
}

.category-checklist__new {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    margin-top: 8px;
}

.category-checklist__links {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin-top: 8px;
}

.category-checklist__link {
    color: #0f62fe;
}
</style>
