import { load as loadYaml } from 'js-yaml';
import type { RecordingAttachment } from 'src/services/decoding-strategies/recording-insights';

/** Attachments shown or parsed in the browser are read up to this size. */
export const MAX_INLINE_BYTES = 512 * 1024;

const TEXT_TYPES = /^text\/|json|yaml|xml|urdf|toml|gpx/i;
const TEXT_NAMES =
    /\.(ya?ml|json|txt|log|xml|urdf|xacro|toml|md|markdown|csv|gpx)$/i;
const STRUCTURED_TYPES = /json|yaml/i;
const STRUCTURED_NAMES = /\.(json|ya?ml)$/i;

/** Rendered previews read the whole attachment, so they get a cap of their own. */
export const MAX_RENDER_BYTES = 16 * 1024 * 1024;

/** The text log viewer shows this much of a file at once. */
const MAX_LOG_BYTES = 2 * 1024 * 1024;

export type RenderKind =
    'html' | 'gpx' | 'log' | 'markdown' | 'csv' | 'pdf' | 'image' | 'video';

/** Kinds the browser shows from the attachment's bytes rather than its text. */
export type MediaKind = Extract<RenderKind, 'pdf' | 'image' | 'video'>;

export const isMediaKind = (kind: RenderKind | undefined): kind is MediaKind =>
    kind === 'pdf' || kind === 'image' || kind === 'video';

/** By extension; the media type an attachment names is often generic. */
const MEDIA_TYPES = new Map([
    ['png', 'image/png'],
    ['jpg', 'image/jpeg'],
    ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'],
    ['gif', 'image/gif'],
    ['bmp', 'image/bmp'],
    ['avif', 'image/avif'],
    ['svg', 'image/svg+xml'],
    ['mp4', 'video/mp4'],
    ['m4v', 'video/mp4'],
    ['webm', 'video/webm'],
    ['ogv', 'video/ogg'],
]);
const KNOWN_MEDIA_TYPES = new Set(MEDIA_TYPES.values());

const extensionOf = (name: string): string => {
    const base = baseNameOf(name);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
};

/**
 * The type an image or video is shown as. An SVG must be image/svg+xml to
 * render in <img>, where its scripts do not run.
 */
export function mediaMimeType(attachment: RecordingAttachment): string {
    const extension = extensionOf(attachment.name);
    const known = MEDIA_TYPES.get(extension);
    if (known) return known;
    const mediaType = attachment.mediaType.toLowerCase();
    return KNOWN_MEDIA_TYPES.has(mediaType) ? mediaType : '';
}

const isPdf = (attachment: RecordingAttachment): boolean =>
    /\bpdf\b/i.test(attachment.mediaType) ||
    extensionOf(attachment.name) === 'pdf';

const isImage = (attachment: RecordingAttachment): boolean =>
    mediaMimeType(attachment).startsWith('image/');

const isVideo = (attachment: RecordingAttachment): boolean =>
    mediaMimeType(attachment).startsWith('video/');

/** Attachments with a preview beyond their text. */
export function renderKindOf(
    attachment: RecordingAttachment,
): RenderKind | undefined {
    if (attachment.size > MAX_RENDER_BYTES) return undefined;
    if (
        /html/i.test(attachment.mediaType) ||
        /\.html?$/i.test(attachment.name)
    ) {
        return 'html';
    }
    if (/gpx/i.test(attachment.mediaType) || /\.gpx$/i.test(attachment.name)) {
        return 'gpx';
    }
    if (
        isTextType(attachment) &&
        (/markdown/i.test(attachment.mediaType) ||
            /\.(md|markdown)$/i.test(attachment.name))
    ) {
        return 'markdown';
    }
    if (
        isTextType(attachment) &&
        (/csv/i.test(attachment.mediaType) || /\.csv$/i.test(attachment.name))
    ) {
        return 'csv';
    }
    if (
        attachment.size <= MAX_LOG_BYTES &&
        (/[/-]log$/i.test(attachment.mediaType) ||
            /\.log$/i.test(attachment.name))
    ) {
        return 'log';
    }
    if (isPdf(attachment)) return 'pdf';
    if (isImage(attachment)) return 'image';
    if (isVideo(attachment)) return 'video';
    return undefined;
}

export const isYaml = (attachment: RecordingAttachment): boolean =>
    /yaml/i.test(attachment.mediaType) || /\.ya?ml$/i.test(attachment.name);

const isTextType = (attachment: RecordingAttachment): boolean =>
    TEXT_TYPES.test(attachment.mediaType) || TEXT_NAMES.test(attachment.name);

/** Text small enough to show as source. */
export const isText = (attachment: RecordingAttachment): boolean =>
    attachment.size <= MAX_INLINE_BYTES && isTextType(attachment);

/** JSON or YAML small enough to parse into fields. */
export const isStructured = (attachment: RecordingAttachment): boolean =>
    attachment.size <= MAX_INLINE_BYTES &&
    (STRUCTURED_TYPES.test(attachment.mediaType) ||
        STRUCTURED_NAMES.test(attachment.name));

/** `inspection/radar/radar_check.json` → `inspection/radar/`. */
export const folderOf = (name: string): string => {
    const slash = name.lastIndexOf('/');
    return slash === -1 ? '' : name.slice(0, slash + 1);
};

export const baseNameOf = (name: string): string =>
    name.slice(name.lastIndexOf('/') + 1);

/** Lowercase extension without the dot, or the media subtype without one. */
export const typeLabelOf = (attachment: RecordingAttachment): string => {
    const base = baseNameOf(attachment.name);
    const dot = base.lastIndexOf('.');
    if (dot > 0) return base.slice(dot + 1).toLowerCase();
    const subtype = attachment.mediaType.split('/')[1] ?? '';
    return subtype.replace(/^x-/, '').replace(/\+.*$/, '') || 'file';
};

const ICONS: [RegExp, string, string][] = [
    [/^(json|ya?ml|toml)$/, 'sym_o_data_object', 'orange-9'],
    [/^(urdf|xacro|xml|gpx|html?)$/, 'sym_o_code', 'blue-8'],
    [/^(png|jpe?g|gif|webp|svg|bmp)$/, 'sym_o_image', 'teal-8'],
    [/^pdf$/, 'sym_o_picture_as_pdf', 'red-8'],
    [/^(log|txt|md|csv)$/, 'sym_o_article', 'grey-8'],
];

export const iconOf = (
    attachment: RecordingAttachment,
): { name: string; color: string } => {
    const label = typeLabelOf(attachment);
    const match = ICONS.find(([pattern]) => pattern.test(label));
    return match
        ? { name: match[1], color: match[2] }
        : { name: 'sym_o_draft', color: 'grey-7' };
};

/** The leading part every name shares, cut back to a `_`, `-` or `/`. */
export function sharedPrefix(names: string[]): string {
    if (names.length < 2) return '';
    let prefix = names[0] ?? '';
    for (const name of names) {
        while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
    }
    const cut = Math.max(
        prefix.lastIndexOf('_'),
        prefix.lastIndexOf('-'),
        prefix.lastIndexOf('/'),
    );
    return cut > 0 ? prefix.slice(0, cut + 1) : '';
}

export type FieldValue = string | number | boolean | null;

/**
 * Nested objects become dot paths (`settings.thresholds.face`). Arrays are
 * left out: their items rarely line up across attachments as columns.
 */
export function flattenFields(
    value: unknown,
    prefix = '',
    into: Record<string, FieldValue> = {},
): Record<string, FieldValue> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return into;
    }
    for (const [key, child] of Object.entries(value)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (
            child === null ||
            ['string', 'number', 'boolean'].includes(typeof child)
        ) {
            into[path] = child as FieldValue;
        } else if (child instanceof Date) {
            into[path] = child.toISOString();
        } else {
            flattenFields(child, path, into);
        }
    }
    return into;
}

/** Parses JSON or YAML text; anything but an object gives no fields. */
export function parseFields(
    attachment: RecordingAttachment,
    text: string,
): Record<string, FieldValue> | undefined {
    try {
        const parsed: unknown = isYaml(attachment)
            ? loadYaml(text)
            : JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object') return undefined;
        if (Array.isArray(parsed)) return undefined;
        return flattenFields(parsed);
    } catch {
        return undefined;
    }
}

/**
 * Columns for the fields view: paths at least two rows share. The most
 * shared come first, and among those the ones whose values differ, since a
 * value every row repeats tells the rows apart least.
 */
export function sharedFieldPaths(
    rows: Record<string, FieldValue>[],
    limit: number,
): string[] {
    const stats = new Map<string, { count: number; values: Set<string> }>();
    for (const row of rows) {
        for (const [path, value] of Object.entries(row)) {
            const entry = stats.get(path) ?? { count: 0, values: new Set() };
            entry.count++;
            entry.values.add(String(value));
            stats.set(path, entry);
        }
    }
    const minimum = Math.min(2, rows.length);
    const varies = (entry: { count: number; values: Set<string> }): number =>
        entry.values.size > 1 || entry.count < rows.length ? 1 : 0;
    return [...stats.entries()]
        .filter(([, entry]) => entry.count >= minimum)
        .toSorted(([, a], [, b]) => b.count - a.count || varies(b) - varies(a))
        .slice(0, limit)
        .map(([path]) => path);
}

export interface AttachmentQuery {
    /** Words matched against the full name. */
    words: string[];
    /** `key:value` terms, keys lowercased. */
    terms: { key: string; value: string }[];
}

const unquote = (value: string): string =>
    value.replace(/^"(.*?)"?$/, '$1').toLowerCase();

/** Splits `folder:inspection "two words" status:ok` into words and terms. */
export function parseAttachmentQuery(input: string): AttachmentQuery {
    const query: AttachmentQuery = { words: [], terms: [] };
    const tokens = input.match(/(?:[^\s"]+:)?"[^"]*"|\S+/g) ?? [];
    for (const token of tokens) {
        const colon = token.indexOf(':');
        // A key still waiting for its value filters nothing yet.
        if (colon > 0 && colon === token.length - 1) continue;
        if (colon > 0) {
            query.terms.push({
                key: token.slice(0, colon).toLowerCase(),
                value: unquote(token.slice(colon + 1)),
            });
        } else {
            query.words.push(unquote(token));
        }
    }
    return query;
}

export const ATTACHMENT_KEYS = ['name', 'type', 'folder'];

/** Whether the query filters on parsed content rather than the index. */
export const usesFields = (query: AttachmentQuery): boolean =>
    query.terms.some((term) => !ATTACHMENT_KEYS.includes(term.key));

export function matchesQuery(
    attachment: RecordingAttachment,
    fields: Record<string, FieldValue> | undefined,
    query: AttachmentQuery,
): boolean {
    const name = attachment.name.toLowerCase();
    if (!query.words.every((word) => name.includes(word))) return false;
    return query.terms.every(({ key, value }) => {
        switch (key) {
            case 'name': {
                return baseNameOf(name).includes(value);
            }
            case 'type': {
                return (
                    typeLabelOf(attachment) === value ||
                    attachment.mediaType.toLowerCase().includes(value)
                );
            }
            case 'folder': {
                return folderOf(name).includes(value);
            }
            default: {
                if (!fields) return false;
                return Object.entries(fields).some(
                    ([path, fieldValue]) =>
                        (path.toLowerCase() === key ||
                            path.toLowerCase().endsWith(`.${key}`)) &&
                        String(fieldValue).toLowerCase().includes(value),
                );
            }
        }
    });
}
