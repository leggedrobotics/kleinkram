<template>
    <div class="projects-container dashboard-card">
        <q-card class="full-width q-pa-md header-row" flat>
            <span style="font-size: larger">Recently used projects</span>
            <q-btn
                flat
                dense
                no-caps
                color="primary"
                label="View all"
                icon-right="sym_o_arrow_forward"
                aria-label="Show all projects"
                @click="toProjects"
            />
        </q-card>

        <q-separator />

        <!-- Compact list on phones and tablets -->
        <q-list
            v-if="projects.length > 0 && isMobile"
            separator
            class="project-list"
        >
            <q-item
                v-for="project in projects"
                :key="project.uuid"
                v-ripple
                clickable
                class="project-list-item"
                @click="() => goToProject(project.uuid)"
            >
                <q-item-section>
                    <q-item-label lines="1">{{ project.name }}</q-item-label>
                    <q-item-label caption lines="2">
                        {{ project.description }}
                    </q-item-label>
                    <q-item-label caption class="text-grey-6">
                        Updated {{ timeAgo(project) }}
                    </q-item-label>
                </q-item-section>
                <q-item-section side>
                    <q-icon name="sym_o_chevron_right" size="20px" />
                </q-item-section>
            </q-item>
        </q-list>

        <div v-else-if="projects.length > 0" class="card-grid-container">
            <div class="card-grid">
                <router-link
                    v-for="project in projects"
                    :key="project.uuid"
                    v-ripple
                    :to="`/project/${project.uuid}`"
                    class="card"
                >
                    <h4 class="card-title" :title="project.name">
                        {{ project.name }}
                    </h4>
                    <p class="card-description">{{ project.description }}</p>
                    <span class="card-updated">
                        Updated {{ timeAgo(project) }}
                    </span>
                </router-link>
            </div>
        </div>

        <!-- Empty State -->
        <div v-else class="empty-state-wrapper">
            <div class="empty-state-content">
                <q-icon name="sym_o_box" size="lg" color="grey-6" />
                <span class="text-h6 text-grey-7 q-mt-md">
                    No recent projects
                </span>
                <span class="text-body1 text-grey-6 q-mt-sm">
                    Your recently used projects will appear here.
                </span>
            </div>
        </div>
    </div>
</template>

<script lang="ts" setup>
import {
    RecentProjectDto,
    RecentProjectsDto,
} from '@kleinkram/api-dto/types/project/recent-projects.dto';
import { useQuery } from '@tanstack/vue-query';
import { formatDistanceToNow } from 'date-fns';
import { useQuasar } from 'quasar';
import { recentProjects } from 'src/services/queries/project';
import { computed, ComputedRef } from 'vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const $q = useQuasar();

/**
 * Below 1024px the cards become a compact, tappable list: the panel is too
 * narrow for more than one or two cards side by side.
 */
const isMobile = computed(() => $q.screen.lt.md);

const { data } = useQuery<RecentProjectsDto | undefined>({
    queryKey: ['projects', 5],
    queryFn: () => recentProjects(5),
});

const toProjects = async (): Promise<void> => {
    await router.push('projects');
};

const projects: ComputedRef<RecentProjectDto[]> = computed(() =>
    data.value ? data.value.data : [],
);

async function goToProject(uuid: string): Promise<void> {
    await router.push(`/project/${uuid}`);
}

const timeAgo = (project: RecentProjectDto): string => {
    return formatDistanceToNow(project.updatedAt, { addSuffix: true });
};
</script>

<style scoped>
.projects-container {
    grid-column: span 2;
    background-color: white;
    display: grid;
    grid-template-rows: 50px 2px auto;
}

.header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
}

/*
 * The panel shows as many of the recent projects as fit side by side at a
 * readable width; "View all" leads to the rest.
 */
.card-grid-container {
    container-type: inline-size;
    min-height: 0;
}

.card-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    height: 100%;
}

.card-grid > .card:nth-child(n + 4) {
    display: none;
}

@container (min-width: 880px) {
    .card-grid {
        grid-template-columns: repeat(4, minmax(0, 1fr));
    }

    .card-grid > .card:nth-child(4) {
        display: flex;
    }
}

@container (min-width: 1100px) {
    .card-grid {
        grid-template-columns: repeat(5, minmax(0, 1fr));
    }

    .card-grid > .card:nth-child(5) {
        display: flex;
    }
}

.card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 16px;
    color: inherit;
    text-decoration: none;
    cursor: pointer;
    position: relative;
}

.card + .card {
    border-left: 1px solid rgba(0, 0, 0, 0.12);
}

.card:hover {
    background-color: #e0e0e0;
}

.card-title {
    margin: 8px 0 16px;
    padding: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.card-description {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    overflow: hidden;
    overflow-wrap: anywhere;
    margin: 0 0 auto;
    line-height: 1.8em;
}

.card-updated {
    margin-top: 16px;
}

/*
 * Tablets keep the fixed 350px dashboard row, so the list has to scroll
 * inside the panel; on phones the panel grows with its content instead.
 */
.project-list {
    min-height: 0;
    overflow-y: auto;
}

.project-list-item {
    min-height: 48px;
}

.empty-state-wrapper {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    min-height: 200px;
    padding: 16px;
    flex-grow: 1;
}

.empty-state-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
}
</style>
