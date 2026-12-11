<template>
    <q-tabs>
        <q-route-tab v-if="!user" :to="ROUTES.LOGIN.path">
            Sign in
        </q-route-tab>

        <div v-else class="flex row justify-end" style="height: 56px">
            <header-create-menu />

            <div
                :style="{
                    margin: $q.screen.gt.xs
                        ? 'auto 10px auto 30px'
                        : 'auto 0 auto 8px',
                }"
            >
                <header-icon-button
                    icon="sym_o_export_notes"
                    label="Uploads"
                    tooltip="Processing uploads"
                >
                    <q-linear-progress
                        v-if="isUploading"
                        indeterminate
                        size="4px"
                        color="blue"
                        style="position: absolute; top: 35px; width: 30px"
                    />
                    <q-menu
                        v-model="isOverlayVisible"
                        :offset="$q.screen.gt.xs ? [110, 20] : [0, 20]"
                        :style="{
                            width: $q.screen.gt.xs ? '400px' : '100vw',
                            maxWidth: '100vw',
                            overflow: 'hidden',
                        }"
                    >
                        <div
                            :style="{
                                width: $q.screen.gt.xs ? '400px' : '100%',
                            }"
                        >
                            <q-card-section
                                style="
                                    padding-bottom: 5px;
                                    padding-top: 4px;
                                    max-height: 40px;
                                "
                            >
                                <q-item style="padding-bottom: 0">
                                    <q-item-section>
                                        <b>Uploads</b>
                                    </q-item-section>
                                </q-item>
                            </q-card-section>

                            <template v-if="uploadsWithoutCompleted.length > 0">
                                <q-card-section
                                    class="q-py-xs"
                                    style="max-height: 40px"
                                >
                                    <q-item style="padding-top: 0">
                                        <q-item-section>
                                            <div class="row items-center">
                                                <q-spinner
                                                    v-if="progress !== 100"
                                                    size="20px"
                                                />
                                                <span class="q-ml-sm"
                                                    >{{ Math.round(progress) }}%
                                                    ({{ timeEstimated }})</span
                                                >
                                            </div>
                                        </q-item-section>
                                    </q-item>
                                </q-card-section>
                                <q-card-section class="q-py-xs">
                                    <q-item>
                                        <q-item-section>
                                            Don't close this tab while files are
                                            uploading
                                        </q-item-section>
                                    </q-item>
                                    <q-item
                                        v-for="upload in uploadsWithoutCompleted.slice(
                                            0,
                                            5,
                                        )"
                                        :key="upload.value.uuid"
                                    >
                                        <div class="row items-center">
                                            <q-icon
                                                name="sym_o_upload_file"
                                                size="3em"
                                            />
                                            <q-item-section>
                                                {{ upload.value.name }}
                                                <br />
                                                <p
                                                    v-if="
                                                        !upload.value.canceled
                                                    "
                                                >
                                                    {{
                                                        Math.round(
                                                            (upload.value
                                                                .uploaded /
                                                                upload.value
                                                                    .size) *
                                                                100,
                                                        )
                                                    }}%
                                                </p>
                                                <i v-else> Upload canceled </i>
                                            </q-item-section>
                                        </div>
                                    </q-item>

                                    <span
                                        v-if="
                                            uploadsWithoutCompleted.length > 5
                                        "
                                    >
                                        <q-item>
                                            <q-item-section>
                                                <span
                                                    >And
                                                    {{
                                                        uploadsWithoutCompleted.length -
                                                        5
                                                    }}
                                                    more</span
                                                >
                                            </q-item-section>
                                        </q-item>
                                    </span>
                                </q-card-section>
                            </template>
                            <q-card-section v-else class="q-py-xs">
                                <q-item>
                                    <q-item-section class="text-grey-8">
                                        No uploads in progress
                                    </q-item-section>
                                </q-item>
                            </q-card-section>
                            <div
                                style="
                                    width: 100%;
                                    display: flex;
                                    margin-bottom: 8px;
                                "
                            >
                                <q-btn
                                    flat
                                    full-width
                                    outline
                                    style="margin: 8px auto; width: 200px"
                                    class="button-border"
                                    color="black"
                                    label="Open pending uploads"
                                    :to="ROUTES.UPLOAD.path"
                                    @click="hideOverlay"
                                />
                            </div>
                        </div>
                    </q-menu>
                </header-icon-button>
            </div>

            <header-icon-button
                icon="sym_o_help"
                label="Documentation"
                href="https://kleinkram.dev/usage/getting-started"
            />

            <header-cli-menu
                :style="{ marginRight: $q.screen.gt.xs ? '10px' : '0' }"
            />

            <header-profile-menu />
        </div>
    </q-tabs>
</template>

<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query';
import HeaderIconButton from 'layouts/main-layout/header/header-icon-button.vue';
import { useQuasar } from 'quasar';
import { useIsUploading, useUser } from 'src/hooks/query-hooks';
import ROUTES from 'src/router/routes';
import { computed, inject, ref, watch } from 'vue';
import HeaderCliMenu from './header-cli-menu.vue';
import HeaderCreateMenu from './header-create-menu.vue';
import HeaderProfileMenu from './header-profile-menu.vue';

const $q = useQuasar();

const isUploading = useIsUploading();
const { data: user } = useUser();

// watch changes of is_uploading and invalidate queries
const queryClient = useQueryClient();
watch(isUploading, () =>
    queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'files',
    }),
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment
const uploads: any = inject('uploads');

const uploadsWithoutCompleted = computed(() =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    uploads.value.filter((upload: any) => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        return upload.value.uploaded / upload.value.size < 1;
    }),
);

const uncompletedUploads = computed(() =>
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    uploads.value.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access
        (upload: any) => !upload.value.completed && upload.value.uploaded > 0,
    ),
);

const totalToUpload = computed(() =>
    // @ts-ignore
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    uploads.value.reduce(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (accumulator: number, upload: any) =>
            accumulator +
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (upload.value.canceled ? 0 : (upload.value.size as number)),
        0,
    ),
);
const totalUploaded = computed(() =>
    // @ts-ignore
    // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
    uploads.value.reduce(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (accumulator: number, upload: any) =>
            accumulator +
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
            (upload.value.canceled ? 0 : (upload.value.uploaded as number)),
        0,
    ),
);
const progress = computed(() =>
    totalToUpload.value === 0
        ? 100
        : (totalUploaded.value / totalToUpload.value) * 100,
);

const averageUploadSpeed = computed(() => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
    if (uncompletedUploads.value.length === 0) return 0;
    return (
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
        uncompletedUploads.value.reduce(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (accumulator: number, upload: any) =>
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                accumulator + (upload.value.speed as number),
            0,
            // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
        ) / uncompletedUploads.value.length
    );
});
const timeEstimated = computed(() => {
    const remainingSize = totalToUpload.value - totalUploaded.value;
    if (remainingSize === 0) return '0 min';
    if (averageUploadSpeed.value === 0) return 'Calculating...';
    const remainingTime = remainingSize / averageUploadSpeed.value;
    if (Number.isNaN(remainingTime)) return 'Calculating...';
    const ave = Math.round(remainingTime / 60);
    return `${ave.toString()} min`;
});

const isOverlayVisible = ref(false);

const hideOverlay = (): void => {
    isOverlayVisible.value = false;
};
</script>
