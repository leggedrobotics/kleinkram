<template>
    <div class="html-attachment-view">
        <div v-if="sandboxFailed" class="text-caption text-grey-7 q-mb-xs">
            <q-icon name="sym_o_warning" size="14px" class="q-mr-xs" />
            The sandbox host did not answer, so the page is shown offline.
        </div>
        <div
            v-if="externalHosts.length > 0"
            class="text-caption text-grey-7 q-mb-xs"
        >
            <template v-if="online || externalAllowed">
                <q-icon name="sym_o_public" size="14px" class="q-mr-xs" />
                Loads external resources ({{ externalHosts.length }})
                <q-tooltip max-width="360px">
                    Your browser contacts these hosts:
                    {{ externalHosts.join(', ') }}
                </q-tooltip>
            </template>
            <template v-else>
                <q-icon name="sym_o_block" size="14px" class="q-mr-xs" />
                External resources blocked ({{ externalHosts.length }})
                <q-tooltip max-width="360px">
                    {{ externalHosts.join(', ') }}
                </q-tooltip>
                <q-btn
                    flat
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    icon="sym_o_public"
                    label="Load external resources"
                    class="q-ml-sm"
                    @click="allowExternal"
                >
                    <q-tooltip max-width="360px">
                        Your browser contacts these hosts:
                        {{ externalHosts.join(', ') }}
                    </q-tooltip>
                </q-btn>
            </template>
        </div>
        <div
            v-if="stopped"
            class="html-attachment-view__stopped row items-center justify-center q-gutter-sm text-grey-8 bg-white rounded-borders"
        >
            <q-icon name="sym_o_block" size="20px" />
            <span>{{ STOP_REASONS[stopped] }}</span>
            <q-btn
                flat
                dense
                no-caps
                color="primary"
                label="Load again"
                @click="reload"
            />
        </div>
        <iframe
            v-else-if="url"
            ref="frame"
            :key="url"
            :src="url"
            sandbox="allow-scripts"
            referrerpolicy="no-referrer"
            :allow="PERMISSIONS"
            :title="title"
            class="html-attachment-view__frame bg-white rounded-borders"
            @load="onLoad"
        ></iframe>
    </div>
</template>

<script setup lang="ts">
import ENV from 'src/environment';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

/**
 * Renders an HTML attachment with its scripts.
 *
 * `allow-scripts` without `allow-same-origin` gives the page an opaque
 * origin: it reaches neither Kleinkram's cookies and storage nor this page.
 *
 * The frame shows a page that receives the attachment by `postMessage` and
 * writes it into itself. With a sandbox host configured, that is
 * `attachment-sandbox.html` on that host, and the attachment may load
 * resources from the internet. Without one, or when it does not answer, it is
 * `attachment-frame.html` on this origin, whose response header sandboxes it
 * wherever it is opened, and the attachment gets a policy that allows only
 * what is inline in it, or, once the visitor asks for it, resources over https
 * as well. A page with an address of its own rather than a blob URL, which
 * would run on this origin when opened as a tab, or `srcdoc`, whose base URL
 * would be the address of this page, project and file IDs included.
 */
const props = defineProps<{
    html: string;
    title: string;
}>();

const OFFLINE_POLICY = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
].join('; ');

/**
 * What the visitor allows with "Load external resources" when there is no
 * sandbox host: libraries, styles, fonts and images over https, as a Folium
 * map needs them. Requests from scripts stay blocked, so the page can show
 * a map but not send what it holds anywhere with `fetch`.
 */
const EXTERNAL_POLICY = [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' https:",
    "style-src 'unsafe-inline' https:",
    'img-src https: data: blob:',
    'font-src https: data:',
    'media-src https: data: blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
].join('; ');

const PERMISSIONS = [
    'accelerometer',
    'autoplay',
    'bluetooth',
    'camera',
    'clipboard-read',
    'clipboard-write',
    'display-capture',
    'encrypted-media',
    'fullscreen',
    'gamepad',
    'geolocation',
    'gyroscope',
    'hid',
    'identity-credentials-get',
    'local-network-access',
    'magnetometer',
    'microphone',
    'midi',
    'payment',
    'picture-in-picture',
    'publickey-credentials-get',
    'screen-wake-lock',
    'serial',
    'sync-xhr',
    'usb',
    'web-share',
]
    .map((feature) => `${feature} 'none'`)
    .join('; ');

/**
 * The sandbox host may let attachments contact the internet only because its
 * origin holds nothing. This page's origin holds Kleinkram's session, so a
 * sandbox host there is ignored in favor of `attachment-frame.html` and its
 * stricter policy.
 */
function sandboxUrl(): string | undefined {
    const configured = ENV.ATTACHMENT_SANDBOX_URL;
    if (configured === undefined) return undefined;
    try {
        const parsed = new URL(configured, globalThis.location.href);
        if (parsed.origin === globalThis.location.origin) {
            console.warn(
                'VITE_ATTACHMENT_SANDBOX_URL is on the origin of the web app; HTML attachments are shown offline.',
            );
            return undefined;
        }
        parsed.hash = '';
        return parsed.href;
    } catch {
        return undefined;
    }
}
const SANDBOX_URL = sandboxUrl();
const FRAME_URL = new URL(
    `${import.meta.env.BASE_URL}attachment-frame.html`,
    globalThis.location.href,
).href;

/*
 * WebRTC reaches STUN and TURN servers past any content security policy, so
 * its constructors are gone before the attachment's first script runs.
 *
 * The guard also reports to this page that the attachment started, finished
 * loading and is being left. Its token is only in this script, which removes
 * itself, so a page the frame navigated to cannot send the reports in its
 * place; `parent.postMessage` is taken before the attachment could replace it.
 */
function guardScript(token: string): string {
    return `<script>(() => {
const post = window.parent.postMessage.bind(window.parent);
const report = (state) => post({ kleinkramAttachment: ${JSON.stringify(token)}, state }, '*');
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCRtpSender', 'RTCRtpReceiver', 'RTCIceCandidate', 'RTCSessionDescription']) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch {}
}
window.addEventListener('load', () => report('loaded'), { capture: true, once: true });
for (const event of ['beforeunload', 'pagehide', 'unload']) {
    window.addEventListener(event, () => report('left'), { capture: true });
}
document.currentScript.remove();
})();<\/script>`;
}

type StopReason = 'navigated' | 'stalled';
const STOP_REASONS: Record<StopReason, string> = {
    navigated: 'The page tried to open another address and was stopped.',
    stalled: 'The page did not finish loading and was stopped.',
};
// Generous: a large report with heavy scripts can take a while to load.
const LOAD_TIMEOUT_MS = 20_000;
const SANDBOX_TIMEOUT_MS = 8000;
// The guard's report crosses processes and can arrive before or after the
// frame's load event.
const REPORT_DELAY_MS = 1000;

const frame = ref<HTMLIFrameElement>();
const url = ref<string>();
const stopped = ref<StopReason>();
const sandboxFailed = ref(false);
const externalAllowed = ref(false);
const online = computed(
    () => SANDBOX_URL !== undefined && !sandboxFailed.value,
);
let token = '';
let handshake = '';
let sent = false;
let loadedAt: number | undefined;
let frameLoads = 0;
let sandboxTimer: ReturnType<typeof setTimeout> | undefined;
let loadTimer: ReturnType<typeof setTimeout> | undefined;
let checkTimer: ReturnType<typeof setTimeout> | undefined;

function clearTimers(): void {
    clearTimeout(sandboxTimer);
    clearTimeout(loadTimer);
    clearTimeout(checkTimer);
}

function stop(reason: StopReason): void {
    clearTimers();
    url.value = undefined;
    stopped.value = reason;
}

/*
 * A meta policy can only narrow the one from `attachment-frame.html`'s
 * response header, which allows what "Load external resources" allows.
 */
function attachmentDocument(): string {
    const policy = online.value
        ? ''
        : `<meta http-equiv="Content-Security-Policy" content="${externalAllowed.value ? EXTERNAL_POLICY : OFFLINE_POLICY}">`;
    return `<!DOCTYPE html>${policy}<meta name="referrer" content="no-referrer">${guardScript(token)}${props.html}`;
}

function startLoadTimer(): void {
    loadTimer = setTimeout(() => {
        stop('stalled');
    }, LOAD_TIMEOUT_MS);
}

function reload(): void {
    clearTimers();
    stopped.value = undefined;
    loadedAt = undefined;
    frameLoads = 0;
    sent = false;
    token = crypto.randomUUID();
    handshake = crypto.randomUUID();
    const onSandboxHost = online.value && SANDBOX_URL !== undefined;
    url.value = `${onSandboxHost ? SANDBOX_URL : FRAME_URL}#${handshake}`;
    sandboxTimer = setTimeout(() => {
        if (!onSandboxHost) {
            stop('stalled');
            return;
        }
        sandboxFailed.value = true;
        reload();
    }, SANDBOX_TIMEOUT_MS);
}

/** The receiving page and the attachment written into it both load. */
const EXPECTED_LOADS = 2;

/*
 * The attachment is handed over only after the framed page answered with the
 * handshake from its address, so it never goes to whatever else might answer
 * on that address.
 */
function onSandboxReady(): void {
    if (sent) return;
    sent = true;
    clearTimeout(sandboxTimer);
    frame.value?.contentWindow?.postMessage(
        { kleinkramSandbox: handshake, html: attachmentDocument() },
        '*',
    );
    startLoadTimer();
}

/*
 * Without `allow-same-origin` the frame cannot be kept from navigating
 * itself. The guard's reports tell a navigation apart from the attachment's
 * own load: a load the guard did not report, one more load than the
 * attachment needs, or the guard reporting that the page is being left all
 * mean the frame is somewhere else, and it is taken down rather than showing
 * whatever it navigated to.
 */
function onMessage(event: MessageEvent): void {
    const data = event.data as {
        kleinkramAttachment?: unknown;
        kleinkramSandbox?: unknown;
        state?: unknown;
    } | null;
    // A page being left posts after its frame moved on, so the report only
    // carries the token, not the frame as its source.
    if (data?.kleinkramAttachment === token && data.state === 'left') {
        stop('navigated');
        return;
    }
    if (data === null || event.source !== frame.value?.contentWindow) return;
    if (data.kleinkramSandbox === handshake && data.state === 'ready') {
        onSandboxReady();
        return;
    }
    if (data.kleinkramAttachment !== token) return;
    if (data.state === 'loaded') {
        loadedAt ??= Date.now();
        clearTimeout(loadTimer);
    }
}

function onLoad(): void {
    frameLoads++;
    const lateLoad =
        loadedAt !== undefined && Date.now() - loadedAt > REPORT_DELAY_MS;
    if (frameLoads > EXPECTED_LOADS || lateLoad) {
        stop('navigated');
        return;
    }
    if (frameLoads < EXPECTED_LOADS) return;
    checkTimer = setTimeout(() => {
        if (loadedAt === undefined) stop('navigated');
    }, REPORT_DELAY_MS);
}

/** Hosts the page refers to, shown so an empty map or chart explains itself. */
const externalHosts = computed(() => {
    const hosts = new Set<string>();
    for (const match of props.html.matchAll(
        /(?:src|href)\s*=\s*["']?((?:https?:)?\/\/[^"'\s>]+)/gi,
    )) {
        try {
            hosts.add(new URL(match[1] ?? '', 'https://invalid').host);
        } catch {
            // not a URL after all
        }
    }
    return [...hosts].toSorted();
});

function allowExternal(): void {
    externalAllowed.value = true;
    reload();
}

// The choice was made for one page; another starts offline again.
watch(
    () => props.html,
    () => {
        externalAllowed.value = false;
        reload();
    },
);
onMounted(() => {
    globalThis.addEventListener('message', onMessage);
    reload();
});
onBeforeUnmount(() => {
    globalThis.removeEventListener('message', onMessage);
    clearTimers();
});
</script>

<style scoped>
.html-attachment-view__frame {
    display: block;
    width: 100%;
    height: 560px;
    border: 1px solid #e0e0e0;
    resize: vertical;
}

.html-attachment-view__stopped {
    height: 120px;
    border: 1px solid #e0e0e0;
}
</style>
