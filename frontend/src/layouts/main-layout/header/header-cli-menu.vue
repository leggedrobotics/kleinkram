<template>
    <div style="margin: auto 0">
        <q-btn
            round
            flat
            color="grey-8"
            icon="sym_o_terminal"
            aria-label="Use Kleinkram from the terminal"
        >
            <q-tooltip>Use from terminal</q-tooltip>
            <q-menu
                :offset="[0, 12]"
                anchor="bottom right"
                self="top right"
                :style="{
                    width: $q.screen.gt.xs ? '440px' : '100vw',
                    maxWidth: '100vw',
                    borderRadius: '8px',
                }"
            >
                <div class="cli-menu">
                    <div class="cli-menu__header">
                        <div class="cli-menu__title">
                            Use Kleinkram from the terminal
                        </div>
                        <div v-if="cliConfig" class="cli-menu__subtitle">
                            Server {{ cliConfig.serverVersion }} · needs CLI ≥
                            {{ cliConfig.minCliVersion }}
                        </div>
                    </div>

                    <ol class="cli-menu__steps">
                        <li
                            v-for="(step, index) in steps"
                            :key="step.title"
                            class="cli-menu__step"
                        >
                            <span class="cli-menu__number" aria-hidden="true">
                                {{ index + 1 }}
                            </span>
                            <div class="cli-menu__step-body">
                                <span class="cli-menu__step-title">
                                    {{ step.title }}
                                </span>
                                <div class="cli-menu__command">
                                    <code
                                        :ref="
                                            (element) =>
                                                observeCommand(element, index)
                                        "
                                        :class="{
                                            'fade-start':
                                                overflow[index]?.start,
                                            'fade-end': overflow[index]?.end,
                                        }"
                                        :tabindex="
                                            overflow[index] ? 0 : undefined
                                        "
                                        @scroll="() => updateOverflow(index)"
                                        >{{ step.command }}</code
                                    >
                                    <q-btn
                                        flat
                                        dense
                                        round
                                        size="sm"
                                        color="grey-8"
                                        :icon="
                                            copied === index
                                                ? 'sym_o_check'
                                                : 'sym_o_content_copy'
                                        "
                                        :aria-label="`Copy ${step.command}`"
                                        @click="() => copy(step.command, index)"
                                    >
                                        <q-tooltip>
                                            {{
                                                copied === index
                                                    ? 'Copied'
                                                    : 'Copy'
                                            }}
                                        </q-tooltip>
                                    </q-btn>
                                </div>
                                <span v-if="step.hint" class="cli-menu__hint">
                                    {{ step.hint }}
                                </span>
                            </div>
                        </li>
                    </ol>

                    <div class="cli-menu__footer">
                        <a :href="cliDocumentationUrl" target="_blank">
                            CLI docs
                        </a>
                    </div>
                </div>
            </q-menu>
        </q-btn>
    </div>
</template>

<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query';
import { useQuasar } from 'quasar';
import { getCliConfig } from 'src/services/queries/cli';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import ENV from '../../../environment';

const $q = useQuasar();

const { data: cliConfig } = useQuery({
    queryKey: ['cli-config'],
    queryFn: getCliConfig,
    staleTime: Infinity,
    retry: false,
});

// the address people have in their browser is the one `klein login` expects
const loginUrl = computed(
    () => cliConfig.value?.frontendUrl ?? globalThis.location.origin,
);

const cliDocumentationUrl = computed(
    () => `${cliConfig.value?.docsUrl ?? ENV.DOCS_URL}/usage/python/setup`,
);

const steps = computed(() => [
    { title: 'Install the CLI', command: 'pip install kleinkram' },
    {
        title: 'Sign in to this server',
        command: `klein login ${loginUrl.value}`,
        hint: 'Over SSH you get a code to enter at /cli/activate.',
    },
    { title: 'Try it', command: 'klein project list' },
]);

/*
 * Long commands (e.g. `klein login` with a long host) stay on one line and
 * scroll without a visible scroll bar; a fade at the cut-off edge shows that
 * there is more. Copy always copies the full command.
 */
const commandElements: (HTMLElement | undefined)[] = [];
const overflow = reactive<
    Record<number, { start: boolean; end: boolean } | undefined>
>({});

const updateOverflow = (index: number): void => {
    const element = commandElements[index];
    if (!element) return;
    const hidden = element.scrollWidth - element.clientWidth;
    overflow[index] =
        hidden > 1
            ? {
                  start: element.scrollLeft > 1,
                  end: element.scrollLeft < hidden - 1,
              }
            : undefined;
};

const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
        const index = commandElements.indexOf(entry.target as HTMLElement);
        if (index !== -1) updateOverflow(index);
    }
});

const observeCommand = (element: unknown, index: number): void => {
    const previous = commandElements[index];
    if (previous === element) return;
    if (previous) resizeObserver.unobserve(previous);
    commandElements[index] =
        element instanceof HTMLElement ? element : undefined;
    if (element instanceof HTMLElement) resizeObserver.observe(element);
};

// the login URL arrives with the CLI config, possibly while the menu is open
watch(
    steps,
    () => {
        for (const index of commandElements.keys()) updateOverflow(index);
    },
    { flush: 'post' },
);

onBeforeUnmount(() => {
    resizeObserver.disconnect();
});

const copied = ref<number | undefined>(undefined);

const copy = async (text: string, index: number): Promise<void> => {
    await navigator.clipboard.writeText(text);
    copied.value = index;
    setTimeout(() => {
        if (copied.value === index) copied.value = undefined;
    }, 1500);
};
</script>

<style scoped>
/* Same tokens as BaseDialog: $text-primary #161616, $text-secondary #525252,
   $layer #f4f4f4, $border-subtle #e0e0e0, $link-primary #0f62fe */
.cli-menu {
    color: #161616;
}

.cli-menu__header {
    padding: 20px 24px 0;
}

.cli-menu__title {
    font-size: 1.25rem;
    font-weight: 600;
    line-height: 1.75rem;
}

.cli-menu__subtitle {
    margin-top: 2px;
    color: #525252;
    font-size: 12px;
}

.cli-menu__steps {
    display: flex;
    flex-direction: column;
    gap: 16px;
    margin: 0;
    padding: 16px 24px 24px;
    list-style: none;
}

.cli-menu__step {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr);
    gap: 8px;
}

.cli-menu__number {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    margin-top: 1px;
    border-radius: 50%;
    background: #e0e0e0;
    font-size: 11px;
    font-weight: 600;
}

.cli-menu__step-body {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.cli-menu__step-title {
    font-weight: 500;
}

.cli-menu__command {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    padding: 0 4px 0 12px;
    border-radius: 4px;
    background: #f4f4f4;
}

.cli-menu__command code {
    flex: 1 1 auto;
    min-width: 0;
    overflow-x: auto;
    font-size: 13px;
    white-space: nowrap;
    scrollbar-width: none;
    --fade-start: 0px;
    --fade-end: 0px;
    mask-image: linear-gradient(
        to right,
        transparent,
        #000 var(--fade-start),
        #000 calc(100% - var(--fade-end)),
        transparent
    );
}

.cli-menu__command code::-webkit-scrollbar {
    display: none;
}

.cli-menu__command code.fade-start {
    --fade-start: 24px;
}

.cli-menu__command code.fade-end {
    --fade-end: 24px;
}

/* the mask would clip an outline on the code itself, so ring the box */
.cli-menu__command code:focus-visible {
    outline: none;
}

.cli-menu__command:has(code:focus-visible) {
    outline: 2px solid #0f62fe;
    outline-offset: 2px;
}

.cli-menu__hint {
    color: #525252;
    font-size: 12px;
}

.cli-menu__footer {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    padding: 12px 24px;
    border-top: 1px solid #e0e0e0;
    background: #f4f4f4;
    font-size: 13px;
}

.cli-menu__footer a {
    color: #0f62fe;
    font-weight: 500;
    text-decoration: none;
}

.cli-menu__footer a:hover {
    text-decoration: underline;
}
</style>
