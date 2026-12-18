import type { FileDto } from '@kleinkram/api-dto/types/file/file.dto';
import { FileState, IMAGE_FILE_TYPES } from '@kleinkram/shared';
import { useQuery } from '@tanstack/vue-query';
import { fetchFilteredFiles } from 'src/services/queries/file';
import { computed, ComputedRef, Ref } from 'vue';

/** What a Markdown text may show as images, see `markdown-viewer.vue`. */
export interface MarkdownImages {
    /** Image files by file name; undefined while they are loading. */
    files: ReadonlyMap<string, FileDto> | undefined;
    /** Images added in the editor that are not ingested yet, by file name. */
    pending?: ReadonlyMap<string, Blob>;
}

/**
 * Images stored next to the text rather than in a mission, such as the other
 * attachments of an MCAP. The text refers to them by path, relative to its
 * own folder.
 */
export interface EmbeddedImages {
    /** The folder the text is in, e.g. `reports/`; empty at the top. */
    folder: string;
    /** The paths of the images that can be shown. */
    paths: ReadonlySet<string>;
    read: (path: string) => Promise<Blob | undefined>;
}

const PAGE_SIZE = 100;

async function fetchMissionImages(missionUuid: string): Promise<FileDto[]> {
    const images: FileDto[] = [];
    let total = 0;
    let lastPageSize = 0;
    do {
        const page = await fetchFilteredFiles({
            missionUUID: missionUuid,
            fileTypes: [...IMAGE_FILE_TYPES],
            includeStates: [FileState.OK],
            take: PAGE_SIZE,
            skip: images.length,
            sort: 'filename',
            desc: false,
        });
        images.push(...page.data);
        total = page.count;
        lastPageSize = page.data.length;
    } while (lastPageSize === PAGE_SIZE && images.length < total);
    return images;
}

/**
 * The images of a mission, which its Markdown files may show by file name.
 *
 * @param waiting while true, the list is read again every few seconds, so
 *   an image that was just uploaded shows once it is ingested
 */
export function useMissionImages(
    missionUuid: Ref<string | undefined>,
    waiting?: Ref<boolean>,
): ComputedRef<ReadonlyMap<string, FileDto> | undefined> {
    const query = useQuery({
        // Under the mission's `files` key, so uploads, deletes and renames
        // that invalidate the file list refresh the images as well.
        queryKey: computed(() => ['files', missionUuid.value, 'images']),
        queryFn: () => fetchMissionImages(missionUuid.value ?? ''),
        enabled: computed(() => !!missionUuid.value),
        refetchInterval: computed(() => (waiting?.value ? 2000 : false)),
    });

    return computed(() => {
        const files = query.data.value;
        return files && new Map(files.map((file) => [file.filename, file]));
    });
}
