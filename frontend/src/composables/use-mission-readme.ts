import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileState, FileType, pickReadme } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import { useMission } from 'src/hooks/query-hooks';
import {
    downloadFile,
    fetchFile,
    fetchFilteredFiles,
} from 'src/services/queries/file';
import { getMission } from 'src/services/queries/mission';
import { fetchTextPreview, TextPreview } from 'src/services/text-preview';
import { Readme } from 'src/types/readme';
import { computed, Ref } from 'vue';

const PAGE_SIZE = 100;

/**
 * Every OK markdown file whose name contains "readme.md". The filter is a
 * substring match, so names like `old-readme.md` come back too. All pages
 * are read: stopping early could leave the real README.md out of the
 * candidates.
 */
async function fetchReadmeCandidates(missionUuid: string): Promise<FileDto[]> {
    const candidates: FileDto[] = [];
    let total = 0;
    let lastPageSize = 0;
    do {
        const page = await fetchFilteredFiles({
            missionUUID: missionUuid,
            filename: 'readme.md',
            fileTypes: [FileType.MD],
            includeStates: [FileState.OK],
            take: PAGE_SIZE,
            skip: candidates.length,
            // A fixed order keeps pages from overlapping or skipping files.
            sort: 'filename',
            desc: false,
        });
        candidates.push(...page.data);
        total = page.count;
        lastPageSize = page.data.length;
    } while (lastPageSize === PAGE_SIZE && candidates.length < total);
    return candidates;
}

/** The types a file shown as the README can have. */
export const README_FILE_TYPES: readonly FileType[] = [
    FileType.MD,
    FileType.PDF,
];

/**
 * The marked file if it can be shown, else the README.md. A marked file
 * that was deleted, moved or failed to upload counts as no mark.
 */
async function findReadme(
    missionUuid: string,
    markedUuid: string | null | undefined,
): Promise<FileDto | undefined> {
    if (markedUuid) {
        const marked = await fetchFile(markedUuid).catch(() => null);
        if (
            marked?.mission.uuid === missionUuid &&
            marked.state === FileState.OK &&
            README_FILE_TYPES.includes(marked.type)
        ) {
            return marked;
        }
    }
    return pickReadme(await fetchReadmeCandidates(missionUuid));
}

/**
 * Finds the README of a mission: the file marked as such, else README.md
 * (any casing). The page uses it to pick the default tab and to enable the
 * Mission info tab; the content itself is loaded by `useReadmeContent` once
 * that tab is on screen.
 */
export function useMissionReadme(missionUuid: Ref<string | undefined>) {
    const { data: mission } = useMission(missionUuid);
    const markedUuid = computed(() => mission.value?.readmeFileUuid);
    const readmeQuery = useQuery({
        // Under the mission's `files` key, so uploads, deletes and moves that
        // invalidate the file list re-check for a readme as well.
        queryKey: computed(() => [
            'files',
            missionUuid.value,
            'readme',
            markedUuid.value,
        ]),
        // `null` rather than `undefined`: vue-query rejects undefined data.
        queryFn: async () =>
            (await findReadme(missionUuid.value ?? '', markedUuid.value)) ??
            null,
        enabled: computed(() => !!missionUuid.value && !!mission.value),
    });

    return {
        readme: computed(() => readmeQuery.data.value ?? undefined),
        /** True until we know whether the mission has a readme. */
        isLookupPending: computed(
            () =>
                !!missionUuid.value &&
                (!mission.value || readmeQuery.isPending.value),
        ),
    };
}

/**
 * The text of the listed version, so text and version always match even if
 * someone saves a newer one in between.
 */
async function fetchReadmeContent(file: FileDto): Promise<TextPreview> {
    const url = await downloadFile(file.uuid, false, true, file.versionUuid);
    const preview = await fetchTextPreview(url);
    if (!preview) throw new Error('Could not load the readme');
    return preview;
}

const toReadme = (file: FileDto, preview: TextPreview): Readme => ({
    content: preview.text,
    // every file has a version, the type only allows for older servers
    version: file.versionUuid ?? file.uuid,
    truncated: preview.truncated,
    updatedAt: file.activeVersion?.createdAt ?? file.createdAt,
    updatedBy: undefined,
});

/**
 * The README of a mission as it is saved right now, past the cache.
 */
export async function fetchLatestReadme(
    missionUuid: string,
): Promise<Readme | undefined> {
    const mission = await getMission(missionUuid);
    const file = await findReadme(missionUuid, mission.readmeFileUuid);
    if (file?.type !== FileType.MD) return undefined;
    return toReadme(file, await fetchReadmeContent(file));
}

/** Whether the mission shows a PDF as its README, as the server has it now. */
export async function isReadmePdf(missionUuid: string): Promise<boolean> {
    const mission = await getMission(missionUuid);
    const file = await findReadme(missionUuid, mission.readmeFileUuid);
    return file?.type === FileType.PDF;
}

/**
 * Loads a README's text (at most the text preview cap). Called from the
 * Mission info tab, so opening Files or Action executions directly never
 * downloads it.
 */
export function useReadmeContent(readme: Ref<FileDto | undefined>) {
    const contentQuery = useQuery({
        // The version and hash change when the file is replaced, so a new
        // upload is never served from the cache of the old one.
        queryKey: computed(() => [
            'files',
            'readmeContent',
            readme.value?.uuid,
            readme.value?.versionUuid,
            readme.value?.hash,
        ]),
        queryFn: () => {
            if (!readme.value) throw new Error('There is no readme');
            return fetchReadmeContent(readme.value);
        },
        enabled: computed(() => !!readme.value),
    });

    return {
        content: computed(() =>
            readme.value && contentQuery.data.value
                ? toReadme(readme.value, contentQuery.data.value)
                : undefined,
        ),
        isLoading: contentQuery.isLoading,
        error: contentQuery.error,
        isRetrying: contentQuery.isFetching,
        retry: async (): Promise<void> => {
            await contentQuery.refetch();
        },
    };
}
