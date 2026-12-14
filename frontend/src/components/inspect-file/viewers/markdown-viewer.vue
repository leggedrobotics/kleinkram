<template>
    <div class="bg-white rounded-borders border-solid q-pa-md">
        <div v-if="!bare" class="row justify-end q-mb-sm">
            <q-btn-toggle
                v-model="mode"
                dense
                flat
                no-caps
                toggle-color="primary"
                size="sm"
                :options="[
                    { label: 'Rendered', value: 'rendered' },
                    { label: 'Source', value: 'source' },
                ]"
            />
            <q-btn
                aria-label="Copy content"
                icon="sym_o_content_copy"
                flat
                round
                dense
                size="sm"
                color="grey-7"
                class="q-ml-sm"
                @click="copyRaw"
            >
                <q-tooltip>Copy content</q-tooltip>
            </q-btn>
        </div>

        <q-banner
            v-if="truncated"
            dense
            class="bg-orange-1 text-orange-9 q-mb-md rounded-borders"
        >
            <template #avatar>
                <q-icon name="sym_o_info" />
            </template>
            Only the beginning of this file is previewed. Download it to read
            the rest.
        </q-banner>

        <!-- Markdown is rendered with raw HTML disabled and sanitized by
             DOMPurify. The rule reports on the attribute, several lines below
             the tag, so the directive has to bracket the element. -->
        <!-- eslint-disable vue/no-v-html -->
        <div
            v-if="mode === 'rendered'"
            class="markdown-body"
            v-html="renderedHtml"
        ></div>
        <!-- eslint-enable vue/no-v-html -->
        <div v-else class="code-block bg-grey-1 q-pa-md rounded-borders">
            <pre class="q-ma-none text-code">{{ content }}</pre>
        </div>
    </div>
</template>

<script setup lang="ts">
import { IMAGE_FILE_TYPES } from '@kleinkram/shared';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { copyToClipboard } from 'quasar';
import type {
    EmbeddedImages,
    MarkdownImages,
} from 'src/composables/use-markdown-images';
import {
    fetchImageUrl,
    imageMimeType,
    imageUrl,
} from 'src/services/image-blob';
import { notify } from 'src/services/notify';
import { downloadFile } from 'src/services/queries/file';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';

const properties = withDefaults(
    defineProps<{
        content: string;
        /** Set when `content` is only the leading slice of a larger file. */
        truncated?: boolean;
        /** Only the rendered text, without the source toggle and copy button. */
        bare?: boolean;
        /**
         * The images the text may show: by file name from the mission it
         * belongs to, or by path from where it is embedded. Without them, no
         * image is shown.
         */
        images?: MarkdownImages | EmbeddedImages;
    }>(),
    { truncated: false, bare: false },
);

const mode = ref<'rendered' | 'source'>('rendered');

// `html: false` drops raw HTML blocks in the source, so untrusted markup never
// reaches the renderer; DOMPurify is the second line of defense.
const markdown = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
});

// `- [ ] item` and `- [x] item` become checkboxes, as on GitHub. Pushed last,
// so the item's leading text is already joined into one token.
markdown.core.ruler.push('task_lists', (state) => {
    const { tokens } = state;
    for (let index = 2; index < tokens.length; index++) {
        const inline = tokens[index];
        if (
            inline?.type !== 'inline' ||
            tokens[index - 1]?.type !== 'paragraph_open' ||
            tokens[index - 2]?.type !== 'list_item_open'
        )
            continue;
        const first = inline.children?.[0];
        const match =
            first?.type === 'text'
                ? /^\[([ Xx])\](?: |$)/.exec(first.content)
                : null;
        if (!first || !match) continue;
        first.content = first.content.slice(match[0].length);
        const checkbox = new state.Token('html_inline', '', 0);
        checkbox.content = `<input type="checkbox" class="task-list-checkbox" disabled${
            match[1] === ' ' ? '' : ' checked'
        }>`;
        inline.children?.unshift(checkbox);
        tokens[index - 2]?.attrJoin('class', 'task-list-item');
    }
});

/**
 * Object URLs of the images on screen, by file name and version, or by the
 * pending blob. Only images stored in the mission are shown: the browser
 * fetches an image as soon as the page renders, so a README pointing at a
 * remote image would tell its host who opened the mission and when.
 */
const objectUrls = reactive(new Map<string | Blob, string>());
const failed = reactive(new Set<string | Blob>());
const loading = new Set<string>();

/** The path an image source points at, or why it is not shown. */
function imagePath(
    source: string,
    home: 'mission' | 'file',
): { path: string } | { reason: string } {
    let decoded = source;
    try {
        decoded = decodeURIComponent(source);
    } catch {
        // keep the source as written
    }
    if (/^[a-z][\d+.a-z-]*:/i.test(decoded) || decoded.startsWith('//'))
        return { reason: `only images stored in this ${home} are shown` };
    return { path: decoded.replace(/^\.\//, '') };
}

/** `../figures/map.png` in `reports/` is `figures/map.png`. */
function resolvePath(folder: string, path: string): string | undefined {
    const parts = folder.split('/').filter(Boolean);
    for (const part of path.split('/')) {
        if (part === '' || part === '.') continue;
        if (part !== '..') parts.push(part);
        else if (parts.pop() === undefined) return undefined;
    }
    return parts.join('/');
}

const isEmbedded = (
    images: MarkdownImages | EmbeddedImages,
): images is EmbeddedImages => 'read' in images;

/** The embedded image a source points at, as the key of its object URL. */
function embeddedKey(images: EmbeddedImages, path: string): string | undefined {
    const resolved = resolvePath(images.folder, path);
    return resolved !== undefined && images.paths.has(resolved)
        ? `embedded:${resolved}`
        : undefined;
}

type ResolvedImage = { url: string } | { reason: string } | { loading: true };

function resolveImage(source: string): ResolvedImage {
    const images = properties.images;
    if (!images) return { reason: 'images are not shown here' };
    const target = imagePath(source, isEmbedded(images) ? 'file' : 'mission');
    if ('reason' in target) return target;
    if (isEmbedded(images)) {
        const key = embeddedKey(images, target.path);
        if (key === undefined)
            return { reason: `${target.path} is not in this file` };
        if (failed.has(key))
            return { reason: `${target.path} could not be loaded` };
        const url = objectUrls.get(key);
        return url ? { url } : { loading: true };
    }
    const name = target.path;
    if (name.includes('/')) return { reason: `${name} is not in this mission` };

    const pending = images.pending?.get(name);
    if (pending) {
        const url = objectUrls.get(pending);
        return url ? { url } : { loading: true };
    }
    if (!images.files) return { loading: true };
    const file = images.files.get(name);
    if (!file) return { reason: `${name} is not in this mission` };
    if (!IMAGE_FILE_TYPES.includes(file.type))
        return { reason: `${name} is not an image` };
    const key = `${file.uuid}:${file.versionUuid ?? ''}`;
    if (failed.has(key)) return { reason: `${name} could not be loaded` };
    const url = objectUrls.get(key);
    return url ? { url } : { loading: true };
}

/** Cancels the image reads still running when the viewer goes away. */
const unmounted = new AbortController();
// A function, so the check is made again after every await.
const isUnmounted = (): boolean => unmounted.signal.aborted;

/**
 * Whether the browser can show the image. A file can pass the signature
 * check on upload and still be truncated or corrupt; the README then shows
 * the reason instead of a broken image.
 */
async function isDecodable(url: string): Promise<boolean> {
    const image = new Image();
    image.src = url;
    try {
        await image.decode();
        return true;
    } catch {
        return false;
    }
}

/** Loads one image into an object URL under `key`, unless it is known. */
async function loadImage(
    key: string,
    objectUrlOf: () => Promise<string | undefined>,
): Promise<void> {
    if (objectUrls.has(key) || failed.has(key) || loading.has(key)) return;
    loading.add(key);
    try {
        const objectUrl = await objectUrlOf();
        if (
            objectUrl !== undefined &&
            !isUnmounted() &&
            (await isDecodable(objectUrl))
        )
            objectUrls.set(key, objectUrl);
        else {
            if (objectUrl !== undefined) URL.revokeObjectURL(objectUrl);
            if (!isUnmounted()) failed.add(key);
        }
    } catch (error: unknown) {
        if (isUnmounted()) return;
        console.error(error);
        failed.add(key);
    } finally {
        loading.delete(key);
    }
}

/** Starts loading the images the text refers to. */
async function loadImages(sources: string[]): Promise<void> {
    const images = properties.images;
    if (!images) return;
    for (const source of sources) {
        if (isUnmounted()) return;
        const target = imagePath(
            source,
            isEmbedded(images) ? 'file' : 'mission',
        );
        if (!('path' in target)) continue;
        if (isEmbedded(images)) {
            const key = embeddedKey(images, target.path);
            if (key === undefined) continue;
            await loadImage(key, async () => {
                const blob = await images.read(key.slice('embedded:'.length));
                return blob && imageUrl(blob);
            });
            continue;
        }
        const pending = images.pending?.get(target.path);
        if (pending) {
            if (!objectUrls.has(pending)) {
                const url = await imageUrl(pending);
                if (isUnmounted() || objectUrls.has(pending))
                    URL.revokeObjectURL(url);
                else objectUrls.set(pending, url);
            }
            continue;
        }
        const file = images.files?.get(target.path);
        if (!file || !IMAGE_FILE_TYPES.includes(file.type)) continue;
        await loadImage(`${file.uuid}:${file.versionUuid ?? ''}`, async () =>
            fetchImageUrl(
                await downloadFile(file.uuid, false, true, file.versionUuid),
                imageMimeType(file.type),
                unmounted.signal,
            ),
        );
    }
}

const imageSources = computed(() => {
    const sources: string[] = [];
    const visit = (tokens: ReturnType<typeof markdown.parse>): void => {
        for (const token of tokens) {
            if (token.type === 'image') {
                const source = token.attrGet('src');
                if (source) sources.push(source);
            }
            if (token.children) visit(token.children);
        }
    };
    visit(markdown.parse(properties.content, {}));
    return sources;
});

watch(
    [imageSources, () => properties.images],
    ([sources]) => {
        void loadImages(sources);
    },
    { immediate: true },
);

onBeforeUnmount(() => {
    unmounted.abort();
    for (const url of objectUrls.values()) URL.revokeObjectURL(url);
});

interface RenderEnvironment {
    /** The <img> tags to put in place of their markers after sanitizing. */
    images: string[];
}

// An image becomes a marker that DOMPurify keeps; the <img> is put in only
// after sanitizing, so DOMPurify can keep removing every other <img>.
markdown.renderer.rules.image = (tokens, index, options, environment) => {
    const token = tokens[index];
    const alt = markdown.renderer.renderInlineAsText(
        token?.children ?? [],
        options,
        environment,
    );
    const resolved = resolveImage(token?.attrGet('src') ?? '');
    const escape = markdown.utils.escapeHtml;
    if ('url' in resolved) {
        const { images } = environment as RenderEnvironment;
        images.push(
            `<img src="${escape(resolved.url)}" alt="${escape(alt)}" loading="lazy">`,
        );
        return `<span data-markdown-image="${String(images.length - 1)}"></span>`;
    }
    const detail = 'reason' in resolved ? resolved.reason : 'loading';
    const label = alt ? `Image: ${alt} · ${detail}` : `Image · ${detail}`;
    return `<span class="image-placeholder">[${escape(label)}]</span>`;
};

const renderedHtml = computed(() => {
    const environment: RenderEnvironment = { images: [] };
    const html = DOMPurify.sanitize(
        markdown.render(properties.content, environment),
        {
            ADD_ATTR: ['target', 'rel'],
            FORBID_TAGS: ['img', 'picture', 'source', 'image'],
        },
    );
    return html.replaceAll(
        /<span data-markdown-image="(\d+)"><\/span>/g,
        (_marker, index: string) => environment.images[Number(index)] ?? '',
    );
});

async function copyRaw(): Promise<void> {
    await copyToClipboard(properties.content);
    notify.success('Content copied');
}
</script>

<style scoped>
.border-solid {
    border: 1px solid #e0e0e0;
}
.text-code {
    font-family: monospace;
    font-size: 13px;
}
.code-block {
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
}

/* Markdown output is generated, so it cannot carry Quasar classes. */
.markdown-body {
    max-width: 100%;
    overflow-x: auto;
    line-height: 1.6;
    word-break: break-word;
}
.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
    margin: 24px 0 12px;
    line-height: 1.3;
    font-weight: 600;
}
.markdown-body :deep(h1) {
    font-size: 1.8em;
}
.markdown-body :deep(h2) {
    font-size: 1.45em;
    border-bottom: 1px solid #e0e0e0;
    padding-bottom: 4px;
}
.markdown-body :deep(h3) {
    font-size: 1.2em;
}
.markdown-body :deep(:first-child) {
    margin-top: 0;
}
.markdown-body :deep(p),
.markdown-body :deep(ul),
.markdown-body :deep(ol),
.markdown-body :deep(blockquote) {
    margin: 0 0 12px;
}
.markdown-body :deep(ul),
.markdown-body :deep(ol) {
    padding-left: 24px;
}
.markdown-body :deep(li) {
    margin-bottom: 4px;
}
.markdown-body :deep(code) {
    font-family: monospace;
    font-size: 0.9em;
    background: #f5f5f5;
    border-radius: 3px;
    padding: 1px 4px;
}
.markdown-body :deep(pre) {
    background: #f5f5f5;
    border-radius: 4px;
    padding: 12px;
    overflow-x: auto;
}
.markdown-body :deep(pre code) {
    background: none;
    padding: 0;
}
.markdown-body :deep(blockquote) {
    border-left: 3px solid #e0e0e0;
    padding-left: 12px;
    color: #616161;
}
.markdown-body :deep(table) {
    border-collapse: collapse;
    margin-bottom: 12px;
}
.markdown-body :deep(th),
.markdown-body :deep(td) {
    border: 1px solid #e0e0e0;
    padding: 6px 10px;
    text-align: left;
}
.markdown-body :deep(th) {
    background: #fafafa;
}
.markdown-body :deep(.task-list-item) {
    list-style: none;
}
.markdown-body :deep(.task-list-checkbox) {
    margin: 0 6px 0 -20px;
    vertical-align: middle;
}
.markdown-body :deep(img) {
    max-width: 100%;
    height: auto;
}
.markdown-body :deep(.image-placeholder) {
    color: #757575;
    font-style: italic;
}
.markdown-body :deep(hr) {
    border: none;
    border-top: 1px solid #e0e0e0;
    margin: 20px 0;
}
</style>
