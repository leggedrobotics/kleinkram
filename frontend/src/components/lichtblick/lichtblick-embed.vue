<template>
    <iframe
        v-if="frameUrl"
        ref="frame"
        class="lichtblick-embed"
        :src="frameUrl"
        title="Lichtblick"
        referrerpolicy="origin"
        allow="clipboard-write"
    />
</template>

<script setup lang="ts">
import type { LichtblickTokenDto } from '@kleinkram/api-dto/types/lichtblick/lichtblick-token.dto';
import {
    LICHTBLICK_AUTH_REQUEST_MESSAGE,
    LICHTBLICK_AUTH_TOKEN_MESSAGE,
} from '@kleinkram/shared';
import { getErrorMessage } from 'src/services/error-handling';
import { getLichtblickToken } from 'src/services/queries/lichtblick';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
    /** address of the Lichtblick web app */
    lichtblickUrl: string;
    missionUuid: string;
    /** signed, CORS-enabled URLs; all files must share one format */
    urls: string[];
}>();

const emit = defineEmits<{
    error: [message: string];
}>();

// A new token is pushed this long before the current one expires, since
// Lichtblick does not repeat a request that failed with an expired token.
const REFRESH_MARGIN_MS = 60_000;
const MIN_REFRESH_DELAY_MS = 10_000;

const frame = ref<HTMLIFrameElement | null>(null);
const token = ref<LichtblickTokenDto | undefined>();
// Measured on this computer's clock, which may differ from the server's.
let tokenValidUntil = 0;
const frameUrl = ref<string | undefined>();
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let pendingToken: Promise<void> | undefined;
let isUnmounted = false;

const lichtblickOrigin = computed(() => new URL(props.lichtblickUrl).origin);

function viewerUrl(workspace: string): string {
    const parameters = new URLSearchParams({ workspace });
    if (props.urls.length > 0) {
        parameters.set('ds', 'remote-file');
        for (const url of props.urls) parameters.append('ds.url', url);
    }
    return `${props.lichtblickUrl}/?${parameters.toString()}`;
}

function postToken(): void {
    if (!token.value) return;
    frame.value?.contentWindow?.postMessage(
        { type: LICHTBLICK_AUTH_TOKEN_MESSAGE, token: token.value.token },
        lichtblickOrigin.value,
    );
}

function scheduleRefresh(): void {
    clearTimeout(refreshTimer);
    const delay = tokenValidUntil - Date.now() - REFRESH_MARGIN_MS;
    refreshTimer = setTimeout(
        () => {
            void refreshToken().then(postToken);
        },
        Math.max(delay, MIN_REFRESH_DELAY_MS),
    );
}

async function fetchToken(): Promise<void> {
    try {
        const next = await getLichtblickToken(props.missionUuid);
        if (isUnmounted) return;
        token.value = next;
        tokenValidUntil = Date.now() + next.expiresIn * 1000;
        scheduleRefresh();
    } catch (error: unknown) {
        if (isUnmounted) return;
        emit('error', `No access to shared layouts: ${getErrorMessage(error)}`);
    }
}

// Mounting and a change of files can ask at the same time; they share one request.
function refreshToken(): Promise<void> {
    pendingToken ??= fetchToken().finally(() => {
        pendingToken = undefined;
    });
    return pendingToken;
}

// The refresh timer does not run while the computer sleeps.
function tokenIsFresh(): boolean {
    return (
        token.value !== undefined &&
        tokenValidUntil - Date.now() > REFRESH_MARGIN_MS
    );
}

async function load(): Promise<void> {
    // Lichtblick asks for the token as soon as it starts and waits only a
    // few seconds, so the token has to be ready before the frame loads.
    if (!tokenIsFresh()) await refreshToken();
    if (!token.value) return;
    frameUrl.value = viewerUrl(token.value.workspace);
}

function onMessage(event: MessageEvent): void {
    if (event.origin !== lichtblickOrigin.value) return;
    if (event.source !== frame.value?.contentWindow) return;
    const data: unknown = event.data;
    if (
        typeof data === 'object' &&
        data !== null &&
        'type' in data &&
        data.type === LICHTBLICK_AUTH_REQUEST_MESSAGE
    ) {
        if (tokenIsFresh()) postToken();
        else void refreshToken().then(postToken);
    }
}

onMounted(() => {
    window.addEventListener('message', onMessage);
    void load();
});
onBeforeUnmount(() => {
    isUnmounted = true;
    window.removeEventListener('message', onMessage);
    clearTimeout(refreshTimer);
});

// Lichtblick reads its files from the URL, so other files need a new frame.
watch(() => props.urls, load);
</script>

<style scoped>
.lichtblick-embed {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
}
</style>
