import type { McapAttachmentDto } from '@kleinkram/api-dto/types/file/mcap-attachment.dto';
import { useMcapAttachments } from 'src/hooks/query-hooks';
import type { RecordingAttachment } from 'src/services/decoding-strategies/recording-insights';
import { fetchByteRange } from 'src/services/log-preview';
import { downloadFile } from 'src/services/queries/file';
import { computed, ComputedRef, Ref } from 'vue';

export interface AttachmentSource {
    attachments: ComputedRef<RecordingAttachment[]>;
    read: (index: number) => Promise<Uint8Array | undefined>;
    /** See `McapAttachmentsDto.unindexedCount`. */
    unindexedCount: ComputedRef<number | null>;
    /**
     * Which listing `attachments` comes from: the indexed file version, or
     * the preview while the file is not indexed.
     */
    listingId: ComputedRef<string>;
}

const toRecordingAttachment = (
    attachment: McapAttachmentDto,
): RecordingAttachment => ({
    name: attachment.name,
    mediaType: attachment.mediaType,
    size: Number(attachment.size),
    logTime: BigInt(attachment.logTime ?? 0),
    createTime: BigInt(attachment.createTime ?? 0),
});

/**
 * The attachments of an MCAP file as Kleinkram indexed them at upload, read
 * one at a time from their offset in the stored file.
 *
 * Until a file has been indexed, `fallback` stands in: the attachments the
 * preview finds in the recording's own summary.
 */
export function useStoredAttachments(
    fileUuid: Ref<string | undefined>,
    versionUuid: Ref<string | undefined>,
    isMcap: Ref<boolean>,
    fallback: {
        attachments: ComputedRef<RecordingAttachment[]>;
        read: (index: number) => Promise<Uint8Array | undefined>;
    },
): AttachmentSource {
    const { data } = useMcapAttachments(fileUuid, versionUuid, isMcap);
    const stored = computed(() =>
        data.value?.indexed ? data.value : undefined,
    );

    // A link stays valid for hours; one per version serves every read.
    const links = new Map<string, Promise<string>>();
    const linkTo = (uuid: string, versionUuid: string): Promise<string> => {
        let link = links.get(versionUuid);
        if (!link) {
            link = downloadFile(uuid, true, true, versionUuid);
            links.set(versionUuid, link);
            link.catch(() => links.delete(versionUuid));
        }
        return link;
    };

    const read = async (index: number): Promise<Uint8Array | undefined> => {
        const listing = stored.value;
        const uuid = fileUuid.value;
        if (!listing || !uuid) return fallback.read(index);
        const attachment = listing.attachments[index];
        if (!attachment) return undefined;
        const bytes = await fetchByteRange(
            await linkTo(uuid, listing.versionUuid),
            Number(attachment.dataOffset),
            Number(attachment.size),
        );
        if (bytes?.length !== Number(attachment.size)) {
            throw new Error(`Could not read the attachment ${attachment.name}`);
        }
        return bytes;
    };

    return {
        attachments: computed(() =>
            stored.value
                ? stored.value.attachments.map((attachment) =>
                      toRecordingAttachment(attachment),
                  )
                : fallback.attachments.value,
        ),
        read,
        unindexedCount: computed(() => stored.value?.unindexedCount ?? null),
        listingId: computed(() => stored.value?.versionUuid ?? 'preview'),
    };
}
