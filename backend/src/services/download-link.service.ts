import { FileGuardService } from '@/services/file-guard.service';
import { downloadFilename } from '@/services/file-storage.service';
import { signingKey } from '@/services/signing-keys';
import { DownloadLinkDto } from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { currentRequestOrigin } from '@kleinkram/backend-common/audit/request-origin-context';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { ApiKeyEntity } from '@kleinkram/backend-common/entities/auth/api-key.entity';
import { DownloadLinkEntity } from '@kleinkram/backend-common/entities/file/download-link.entity';
import { FileEventEntity } from '@kleinkram/backend-common/entities/file/file-event.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import {
    isConfirmed,
    resolveFileUuid,
} from '@kleinkram/backend-common/entities/file/file-version.helpers';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import {
    OPAQUE_CONTENT_TYPE,
    contentDisposition,
} from '@kleinkram/backend-common/modules/storage/response-headers';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { AccessGroupRights, FileEventType } from '@kleinkram/shared';
import {
    ForbiddenException,
    GoneException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'node:crypto';
import { Repository } from 'typeorm';

const LINK_LIFETIME_DAYS = 7;

/**
 * How long the storage URL a use redirects to stays valid. A download has to
 * start within it; the storage checks the signature once, at the start.
 */
const REDIRECT_LIFETIME_SECONDS = 60 * 60;

/**
 * Uses of a link from the same address within this time are one row of the
 * audit log, which counts them: a browser that retries or a download manager
 * that opens several connections should not fill the log. The user agent is
 * not part of the key, since a client can send any it likes; the row keeps
 * the one of the first use.
 */
const REPEAT_WINDOW_MS = 60 * 60 * 1000;

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

/**
 * Download links: URLs that anyone who has them can download one version of a
 * file with. They point at the API, which writes every use to the audit log
 * and redirects to the storage, so a shared link leaves a trace each time it
 * is used.
 */
@Injectable()
export class DownloadLinkService {
    private readonly key = signingKey('download-link');

    constructor(
        @InjectRepository(DownloadLinkEntity)
        private readonly linkRepository: Repository<DownloadLinkEntity>,
        @InjectRepository(FileEntity)
        private readonly fileRepository: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
        private readonly fileGuardService: FileGuardService,
    ) {}

    async create(
        fileUuid: string,
        creator: UserEntity,
        versionUuid?: string,
        action?: ActionEntity,
    ): Promise<DownloadLinkDto> {
        const file = await this.fileRepository.findOneOrFail({
            where: {
                uuid: await resolveFileUuid(
                    this.fileRepository.manager,
                    fileUuid,
                ),
            },
            relations: { mission: true },
        });
        const version = await this.fileRepository.manager.findOne(
            FileVersionEntity,
            {
                where: {
                    uuid: versionUuid ?? file.storageUuid,
                    fileUuid: file.uuid,
                },
            },
        );
        // what is still being uploaded was not checked by anyone
        if (!version || !isConfirmed(version) || version.purgedAt)
            throw new NotFoundException(
                `File ${file.uuid} has no version ${versionUuid ?? ''}`.trim(),
            );

        // a link without the event that names its creator must not exist:
        // the event is how the audit log learns of the link and offers to
        // revoke it
        const link = await this.linkRepository.manager.transaction(
            async (manager) => {
                const saved = await manager.save(
                    manager.create(DownloadLinkEntity, {
                        fileUuid: file.uuid,
                        versionUuid: version.uuid,
                        createdByUuid: creator.uuid,
                        expiresAt: new Date(
                            Date.now() +
                                LINK_LIFETIME_DAYS * 24 * 60 * 60 * 1000,
                        ),
                    }),
                );
                await this.auditService.logInTransaction(
                    manager,
                    FileEventType.DOWNLOAD_LINK_CREATED,
                    {
                        fileUuid: file.uuid,
                        filename: file.filename,
                        missionUuid: file.mission?.uuid ?? '',
                        actor: creator,
                        ...(action ? { action } : {}),
                        details: {
                            linkId: saved.uuid,
                            versionNumber: version.versionNumber,
                            expiresIn: `${LINK_LIFETIME_DAYS.toString()} days`,
                            expiresAt: saved.expiresAt.toISOString(),
                        },
                    },
                    true,
                );
                return saved;
            },
        );

        return {
            uuid: link.uuid,
            url: this.urlOf(link, file),
            expiresAt: link.expiresAt,
        };
    }

    /**
     * Writes the use of a link to the audit log and returns the storage URL to
     * redirect to. A use that cannot be written is refused, so no download
     * through a link goes unrecorded.
     */
    async use(token: string): Promise<string> {
        const link = await this.linkOf(token);
        if (link.revokedAt)
            throw new GoneException('This download link was revoked');
        if (link.expiresAt.getTime() <= Date.now())
            throw new GoneException('This download link has expired');
        // the check at creation and the revocation on disable can both miss a
        // link created while its creator was being disabled
        const creator = link.createdByUuid
            ? await this.linkRepository.manager.findOne(UserEntity, {
                  where: { uuid: link.createdByUuid },
                  select: { uuid: true, disabledAt: true },
              })
            : null;
        if (creator?.disabledAt)
            throw new GoneException(
                'This link was created by a user who is disabled',
            );

        // a deleted file or version is gone for its links too, even while the
        // object waits in the storage to be purged
        const file = await this.fileRepository.findOne({
            where: { uuid: link.fileUuid },
            relations: { mission: true },
        });
        const version = await this.fileRepository.manager.findOne(
            FileVersionEntity,
            { where: { uuid: link.versionUuid } },
        );
        if (!file || !version || version.purgedAt)
            throw new GoneException('The file of this download link is gone');

        await this.recordUse(link, file, version);

        return this.dataStorage.getPresignedDownloadUrl(
            version.uuid,
            REDIRECT_LIFETIME_SECONDS,
            {
                contentType: OPAQUE_CONTENT_TYPE,
                contentDisposition: contentDisposition(
                    downloadFilename(file, version),
                ),
            },
        );
    }

    /**
     * Revokes a link before it expires. The user who created it may revoke it,
     * and so may anyone who could change the file. An action key acts by its
     * own rights, never as the creator; a personal key acts as its owner.
     */
    async revoke(
        fileUuid: string,
        linkUuid: string,
        user: UserEntity,
        actionKey?: ApiKeyEntity,
    ): Promise<void> {
        const file = await this.fileRepository.findOneOrFail({
            where: {
                uuid: await resolveFileUuid(
                    this.fileRepository.manager,
                    fileUuid,
                ),
            },
            relations: { mission: true },
        });
        const link = await this.linkRepository.findOne({
            where: { uuid: linkUuid, fileUuid: file.uuid },
        });
        if (!link) throw new NotFoundException('Unknown download link');

        const isCreator = !actionKey && link.createdByUuid === user.uuid;
        const canWrite = actionKey
            ? await this.fileGuardService.canKeyAccessFile(
                  actionKey,
                  file.uuid,
                  AccessGroupRights.WRITE,
              )
            : await this.fileGuardService.canAccessFile(
                  user,
                  file.uuid,
                  AccessGroupRights.WRITE,
              );
        if (!isCreator && !canWrite)
            throw new ForbiddenException(
                'Only the user who created the link or a user with write access to the file can revoke it',
            );

        // only the request that revokes the link logs it, and not without
        // the event, which is how the audit log learns of the revocation
        await this.linkRepository.manager.transaction(async (manager) => {
            const { affected } = await manager
                .createQueryBuilder()
                .update(DownloadLinkEntity)
                .set({ revokedAt: () => 'now()', revokedByUuid: user.uuid })
                .where('uuid = :uuid AND "revokedAt" IS NULL', {
                    uuid: link.uuid,
                })
                .execute();
            if (!affected) return;

            await this.auditService.logInTransaction(
                manager,
                FileEventType.DOWNLOAD_LINK_REVOKED,
                {
                    fileUuid: file.uuid,
                    filename: file.filename,
                    missionUuid: file.mission?.uuid ?? '',
                    actor: user,
                    ...(actionKey?.action ? { action: actionKey.action } : {}),
                    details: { linkId: link.uuid },
                },
                true,
            );
        });
    }

    private async recordUse(
        link: DownloadLinkEntity,
        file: FileEntity,
        version: FileVersionEntity,
    ): Promise<void> {
        const origin = currentRequestOrigin();
        // the lock on the link makes the parallel requests of a download
        // manager wait for each other, so only the first of them adds a row,
        // and makes a use wait for a revocation that is under way
        await this.linkRepository.manager.transaction(async (manager) => {
            const locked = await manager.findOne(DownloadLinkEntity, {
                where: { uuid: link.uuid },
                lock: { mode: 'pessimistic_write' },
            });
            if (!locked || locked.revokedAt)
                throw new GoneException('This download link was revoked');
            const events = manager.getRepository(FileEventEntity);

            const repeated = await events
                .createQueryBuilder('event')
                .select('event.uuid')
                .where('event.file = :fileUuid', { fileUuid: file.uuid })
                .andWhere('event.type = :type', {
                    type: FileEventType.DOWNLOAD_LINK_USED,
                })
                .andWhere('event.createdAt > :since', {
                    since: new Date(Date.now() - REPEAT_WINDOW_MS),
                })
                .andWhere("event.details ->> 'linkId' = :linkId", {
                    linkId: link.uuid,
                })
                .andWhere('event.ipAddress IS NOT DISTINCT FROM :ipAddress', {
                    ipAddress: origin.ipAddress,
                })
                .orderBy('event.createdAt', 'DESC')
                .getOne();
            if (repeated) {
                await events
                    .createQueryBuilder()
                    .update(FileEventEntity)
                    .set({
                        details: () =>
                            `details || jsonb_build_object('count', COALESCE((details ->> 'count')::int, 1) + 1, 'lastUsedAt', now())`,
                    })
                    .where('uuid = :uuid', { uuid: repeated.uuid })
                    .execute();
                return;
            }

            await events.save(
                events.create({
                    type: FileEventType.DOWNLOAD_LINK_USED,
                    file,
                    filenameSnapshot: file.filename,
                    ...(file.mission ? { mission: file.mission } : {}),
                    ...origin,
                    details: {
                        linkId: link.uuid,
                        versionNumber: version.versionNumber,
                        linkCreatedBy: link.createdByUuid,
                        success: true,
                    },
                }),
            );
        });
    }

    private async linkOf(token: string): Promise<DownloadLinkEntity> {
        const [uuid = '', signature = ''] = token.split('.');
        const expected = Buffer.from(this.sign(uuid));
        const given = Buffer.from(signature);
        const link =
            UUID.test(uuid) &&
            expected.length === given.length &&
            crypto.timingSafeEqual(expected, given)
                ? await this.linkRepository.findOne({ where: { uuid } })
                : null;
        if (!link) throw new NotFoundException('Unknown download link');
        return link;
    }

    private urlOf(link: DownloadLinkEntity, file: FileEntity): string {
        // only there so that browsers and `curl -O` save under the right
        // name; the name of the download comes from the file
        const name = encodeURIComponent(file.filename);
        return `${environment.BACKEND_URL}/download/${link.uuid}.${this.sign(link.uuid)}/${name}`;
    }

    private sign(uuid: string): string {
        return crypto
            .createHmac('sha256', this.key)
            .update(uuid)
            .digest('base64url');
    }
}
