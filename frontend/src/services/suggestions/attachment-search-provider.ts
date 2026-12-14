import {
    ATTACHMENT_KEYS,
    baseNameOf,
    type FieldValue,
    folderOf,
    typeLabelOf,
} from 'src/services/attachment-fields';
import type { RecordingAttachment } from 'src/services/decoding-strategies/recording-insights';
import type {
    Suggestion,
    SuggestionContext,
    SuggestionProvider,
} from './suggestion-types';

export interface AttachmentSearchData {
    attachments: RecordingAttachment[];
    /** Parsed fields of the attachments read so far. */
    fields: Record<string, FieldValue>[];
}

const LIMIT = 8;
// A suggestion is something to pick, not a whole document to read.
const MAX_VALUE_LENGTH = 60;

const KEY_DESCRIPTIONS: Record<string, string> = {
    name: 'Filter by file name',
    type: 'Filter by type',
    folder: 'Filter by folder',
};
const KEY_ICONS: Record<string, string> = {
    name: 'sym_o_title',
    type: 'sym_o_description',
    folder: 'sym_o_folder',
};
const FIELD_ICON = 'sym_o_data_object';

/** Highlighted in the search input. */
export const attachmentSearchKeys = (data: AttachmentSearchData): string[] => [
    ...ATTACHMENT_KEYS.map((key) => `${key}:`),
    ...fieldPaths(data.fields).map(([path]) => `${path}:`),
];

const lastWordOf = (input: string): string =>
    /([a-zA-Z0-9_.-]+:"[^"]*|[a-zA-Z0-9_:=><!/.\-@#~"]+)$/.exec(input)?.[1] ??
    '';

/** Values counted by how many attachments have them, most frequent first. */
function ranked(values: string[]): [string, number][] {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts.entries()].toSorted(
        ([a, countA], [b, countB]) => countB - countA || a.localeCompare(b),
    );
}

const fieldPaths = (fields: Record<string, FieldValue>[]): [string, number][] =>
    ranked(fields.flatMap((row) => Object.keys(row)));

const matchesPath = (path: string, key: string): boolean => {
    const lower = path.toLowerCase();
    return lower === key || lower.endsWith(`.${key}`);
};

function valuesOf(key: string, data: AttachmentSearchData): string[] {
    switch (key) {
        case 'name': {
            return data.attachments.map((a) => baseNameOf(a.name));
        }
        case 'type': {
            return data.attachments.map((a) => typeLabelOf(a));
        }
        case 'folder': {
            return data.attachments
                .map((a) => folderOf(a.name))
                .filter((folder) => folder !== '');
        }
        default: {
            return data.fields.flatMap((row) =>
                Object.entries(row)
                    .filter(([path]) => matchesPath(path, key))
                    .map(([, value]) => String(value)),
            );
        }
    }
}

const plural = (count: number): string =>
    count === 1 ? '1 attachment' : `${count.toLocaleString()} attachments`;

function keySuggestions(
    word: string,
    data: AttachmentSearchData,
): Suggestion[] {
    const lower = word.toLowerCase();
    const keys: Suggestion[] = ATTACHMENT_KEYS.filter((key) =>
        key.startsWith(lower),
    ).map((key) => ({
        label: '',
        value: '',
        prefix: `${key}:`,
        description: KEY_DESCRIPTIONS[key] ?? '',
        icon: KEY_ICONS[key] ?? FIELD_ICON,
        appendSpace: false,
    }));
    const fields = fieldPaths(data.fields)
        .filter(([path]) => {
            const pathLower = path.toLowerCase();
            return (
                pathLower.startsWith(lower) || pathLower.includes(`.${lower}`)
            );
        })
        .map(([path, count]) => ({
            label: '',
            value: '',
            prefix: `${path}:`,
            description: `Field in ${plural(count)}`,
            icon: FIELD_ICON,
            appendSpace: false,
        }));
    return [...keys, ...fields].slice(0, LIMIT);
}

function valueSuggestions(
    word: string,
    data: AttachmentSearchData,
): Suggestion[] {
    const colon = word.indexOf(':');
    const key = word.slice(0, colon);
    const partial = word
        .slice(colon + 1)
        .replace(/^"/, '')
        .toLowerCase();
    const lowerKey = key.toLowerCase();
    return ranked(valuesOf(lowerKey, data))
        .filter(
            ([value]) =>
                value !== '' &&
                value.length <= MAX_VALUE_LENGTH &&
                !value.includes('"') &&
                value.toLowerCase().includes(partial),
        )
        .slice(0, LIMIT)
        .map(([value, count]) => ({
            label: value.includes(' ') ? `"${value}"` : value,
            value,
            prefix: `${key}:`,
            description: plural(count),
            icon: KEY_ICONS[lowerKey] ?? FIELD_ICON,
            appendSpace: true,
        }));
}

/** Suggests the search keys, then the values attachments have for a key. */
export const attachmentSearchProvider: SuggestionProvider<AttachmentSearchData> =
    {
        getSuggestions(
            context: SuggestionContext<AttachmentSearchData>,
        ): Suggestion[] {
            const word = lastWordOf(context.input);
            return word.includes(':')
                ? valueSuggestions(word, context.data)
                : keySuggestions(word, context.data);
        },
    };
