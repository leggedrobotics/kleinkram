import MetadataFilterComponent from 'src/components/files/filter/components/metadata-filter.vue';
import { FilterState } from 'src/composables/use-file-filter';
import { FileSearchContextData } from 'src/composables/use-file-search';
import { KEYWORDS } from 'src/composables/use-filter-parser';
import {
    MetadataTypeOption,
    Suggestion,
    SuggestionContext,
} from 'src/services/suggestions/suggestion-types';
import { BaseFilter } from '../base-filter';

export class MetadataFilter extends BaseFilter<
    FilterState,
    FileSearchContextData
> {
    constructor() {
        super(
            KEYWORDS.METADATA,
            'Metadata',
            'sym_o_label',
            MetadataFilterComponent,
        );
    }

    parse(
        tokenValue: string,
        state: FilterState,
        context: FileSearchContextData,
    ): void {
        if (tokenValue.includes('=')) {
            const [mKey, mValue] = tokenValue.split('=');

            if (mKey && mValue) {
                // Projects own their fields, so a name is one field per
                // project. Filter by all of them; the API compares each in
                // its own datatype.
                for (const metadataType of fieldsNamed(
                    visibleFields(context),
                    mKey,
                )) {
                    // keep the spelling the user typed for the whole group
                    state.metadataFilter[metadataType.uuid] = {
                        name: mKey,
                        value: mValue,
                    };
                }
            }
        }
    }

    override getSuggestions(
        context: SuggestionContext<FileSearchContextData>,
    ): Suggestion[] {
        const lastWord = this.getLastWord(context.input);
        const lowerLast = lastWord.toLowerCase();

        if (!lowerLast.startsWith(this.key)) return [];

        const metaPart = lowerLast.slice(this.key.length);
        const operatorMatch = /([=><!]+)/.exec(metaPart);
        if (operatorMatch) return [];

        const list: Suggestion[] = [];
        const fields = groupByName(visibleFields(context.data));

        // Operators
        const exactField = fields.find((f) => f.key === metaPart);
        if (exactField) {
            for (const op of ['=', '!=', '>', '<', '>=', '<=']) {
                list.push(
                    this.createSuggestion({
                        label: op,
                        value: op,
                        prefix: this.key + exactField.name,
                        description: `Operator ${op}`,
                        icon: 'sym_o_calculate',
                        appendSpace: false,
                        disabled: false,
                    }),
                );
            }
        }

        // Keys: one per name, whatever the number of projects using it
        for (const field of fields) {
            if (field.key === metaPart || !field.key.includes(metaPart)) {
                continue;
            }
            list.push(
                this.createSuggestion({
                    label: field.name,
                    value: field.name + '=',
                    prefix: this.key,
                    description: describeField(field, context.data),
                    icon: 'sym_o_label',
                    appendSpace: false,
                    disabled: false,
                }),
            );
            if (list.length >= 50) break;
        }

        return list;
    }
}

interface FieldGroup {
    key: string;
    name: string;
    datatypes: string[];
    projectCount: number;
}

/** Fields of the selected project, or of all readable projects. */
const visibleFields = (context: FileSearchContextData): MetadataTypeOption[] =>
    context.projectUuid
        ? context.availableMetadataTypes.filter(
              (t) =>
                  t.projectUuid === undefined ||
                  t.projectUuid === context.projectUuid,
          )
        : context.availableMetadataTypes;

const fieldsNamed = (
    fields: MetadataTypeOption[],
    name: string,
): MetadataTypeOption[] =>
    fields.filter((t) => t.name.toLowerCase() === name.toLowerCase());

/** One entry per name ignoring case, spelled as most projects spell it. */
const groupByName = (fields: MetadataTypeOption[]): FieldGroup[] => {
    const groups = new Map<
        string,
        { spellings: Map<string, number>; datatypes: Set<string>; n: number }
    >();
    for (const field of fields) {
        const key = field.name.toLowerCase();
        const group = groups.get(key) ?? {
            spellings: new Map<string, number>(),
            datatypes: new Set<string>(),
            n: 0,
        };
        group.spellings.set(
            field.name,
            (group.spellings.get(field.name) ?? 0) + 1,
        );
        group.datatypes.add(field.datatype);
        group.n++;
        groups.set(key, group);
    }
    return [...groups.entries()]
        .map(([key, group]) => ({
            key,
            name:
                [...group.spellings.entries()].toSorted(
                    (a, b) => b[1] - a[1],
                )[0]?.[0] ?? key,
            datatypes: [...group.datatypes].toSorted(),
            projectCount: group.n,
        }))
        .toSorted(
            (a, b) =>
                b.projectCount - a.projectCount || a.key.localeCompare(b.key),
        );
};

const describeField = (
    field: FieldGroup,
    context: FileSearchContextData,
): string => {
    const types = field.datatypes.join(' · ');
    if (context.projectUuid) return types;
    const projects = `${String(field.projectCount)} project${field.projectCount === 1 ? '' : 's'}`;
    return field.datatypes.length > 1
        ? `${types} · type differs by project · ${projects}`
        : `${types} · ${projects}`;
};
