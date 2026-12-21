<template>
    <!--
        Takes the place of a whole page whose resource could not be loaded.
        The header and the reachable part of the breadcrumbs stay; title, tabs
        and menus of a resource that is not there do not.
    -->
    <section class="page-error-state text-center" role="alert">
        <q-icon :name="presentation.icon" size="48px" class="text-grey-6" />
        <h1 class="page-error-state__title text-grey-9 q-mt-md q-mb-sm">
            {{ presentation.title }}
        </h1>
        <p class="page-error-state__reason text-grey-8 q-ma-none">
            {{ presentation.reason }}
        </p>

        <q-btn
            v-if="showRetry"
            flat
            dense
            no-caps
            icon="sym_o_refresh"
            label="Try again"
            class="button-border q-px-sm q-mt-lg bg-white text-grey-9"
            :loading="isRetrying"
            @click="onRetry"
        />
        <q-btn
            v-else-if="backTo"
            flat
            dense
            no-caps
            icon="sym_o_arrow_back"
            :label="backLabel"
            class="button-border q-px-sm q-mt-lg bg-white text-grey-9"
            :to="backTo"
        />

        <div
            v-if="details || requestId"
            class="q-mt-lg page-error-state__details"
        >
            {{ details }}
            <template v-if="requestId">
                <template v-if="details">·</template>
                <request-id-chip :request-id="requestId" />
            </template>
        </div>
    </section>
</template>

<script setup lang="ts">
import { apiReachable, checkApiNow } from 'src/api/axios';
import RequestIdChip from 'src/components/common/request-id-chip.vue';
import { useUser } from 'src/hooks/query-hooks';
import {
    getErrorMessage,
    getErrorStatus,
    getLoadErrorKind,
    getRequestId,
} from 'src/services/error-handling';
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

const properties = withDefaults(
    defineProps<{
        /** What loading the resource failed with. */
        error: unknown;
        /** The resource in lower case, e.g. `project` or `access group`. */
        resource: string;
        /** Whom to ask for access; the people who can grant it. */
        accessHint?: string;
        /** Where to go instead when the resource cannot be opened. */
        backTo?: RouteLocationRaw;
        backLabel?: string;
        isRetrying?: boolean;
        retry: () => unknown;
    }>(),
    {
        accessHint: 'Ask a project owner or an admin to add you',
        backTo: undefined,
        backLabel: 'Back',
        isRetrying: false,
    },
);

const { data: user } = useUser();

const kind = computed(() => getLoadErrorKind(properties.error));

const resourceTitle = computed(
    () =>
        properties.resource.charAt(0).toUpperCase() +
        properties.resource.slice(1),
);

const presentation = computed(() => {
    switch (kind.value) {
        case 'forbidden': {
            return {
                icon: 'sym_o_lock',
                title: `No access to this ${properties.resource}`,
                reason: `${properties.accessHint}, or check the link.`,
            };
        }
        case 'not-found': {
            return {
                icon: 'sym_o_search_off',
                title: `${resourceTitle.value} not found`,
                reason: 'It may have been deleted, or the link is wrong.',
            };
        }
        case 'network': {
            return {
                icon: 'sym_o_wifi_off',
                title: `Couldn't load this ${properties.resource}`,
                reason: 'Check your connection.',
            };
        }
        default: {
            return {
                icon: 'sym_o_error',
                title: `Couldn't load this ${properties.resource}`,
                reason: 'Something went wrong on our side.',
            };
        }
    }
});

/** Asking again does not change a 403 or a 404, a way out is more useful. */
const showRetry = computed(
    () => kind.value === 'network' || kind.value === 'server',
);

/** Shown after the details, for the user to quote when reporting the bug. */
const requestId = computed(() => getRequestId(properties.error));

/**
 * While the API is unreachable, queries wait for the health check, so ask it
 * at once instead of after its next pause.
 */
const onRetry = (): void => {
    if (!apiReachable.value) checkApiNow();
    void properties.retry();
};

/**
 * The status and the server's message, for whoever reports the bug. On a
 * 403 also the account: with several login providers it is easy to be signed
 * in with the one that has no access.
 */
const details = computed((): string => {
    const status = getErrorStatus(properties.error);
    const parts: (string | number | undefined)[] = [status];
    if (kind.value === 'forbidden' && user.value) {
        const { name, email } = user.value;
        parts.push(
            `signed in as ${email === null ? name : `${name} (${email})`}`,
        );
    } else {
        parts.push(getErrorMessage(properties.error, ''));
    }
    return parts.filter(Boolean).join(' · ');
});
</script>

<style scoped>
.page-error-state {
    max-width: 520px;
    margin: 0 auto;
    padding: 72px 0 48px;
}

.page-error-state__title {
    font-size: 20px;
    font-weight: 500;
    line-height: 28px;
    letter-spacing: normal;
}

.page-error-state__reason {
    font-size: 14px;
    line-height: 20px;
}

.page-error-state__details {
    font-family: monospace;
    font-size: 11px;
    color: #9e9e9e;
    word-break: break-word;
}

@media (max-width: 599px) {
    .page-error-state {
        padding-top: 48px;
    }
}
</style>
