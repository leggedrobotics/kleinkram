import { pendingCopiesOf } from '@kleinkram/backend-common/services/file-copy';
import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';

/**
 * Throws if a file that is about to be deleted is the source of a copy whose
 * data is not copied yet. The files must be locked, see `lockFiles`. Copies
 * that are deleted together with their source need no data any more.
 *
 * The message only counts: the caller may not be allowed to see the copies.
 */
export const assertNotBeingCopied = async (
    manager: EntityManager,
    fileUuids: string[],
): Promise<void> => {
    const deleted = new Set(fileUuids);
    const copies = await pendingCopiesOf(manager, fileUuids);
    const blocking = copies.filter((copy) => !deleted.has(copy.uuid));
    if (blocking.length === 0) return;

    const sources = new Set(blocking.map((copy) => copy.copySourceUuid)).size;
    const subject =
        fileUuids.length === 1
            ? 'This file is'
            : `${sources.toString()} of the ${fileUuids.length.toString()} files ${sources === 1 ? 'is' : 'are'}`;
    const pending =
        blocking.length === 1
            ? '1 copy is'
            : `${blocking.length.toString()} copies are`;
    throw new ConflictException(
        `${subject} still being copied: ${pending} not finished. Nothing was ` +
            'deleted. Try again once the data is copied.',
    );
};
