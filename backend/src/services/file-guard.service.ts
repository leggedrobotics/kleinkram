import { isAdmin, keyScopeAllowsMission } from '@/endpoints/auth/key-scope';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { ApiKeyEntity } from '@kleinkram/backend-common';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import { resolveUploadedFileUuid } from '@kleinkram/backend-common/entities/file/upload.helpers';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { AccessGroupRights } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsRelations, In, Repository } from 'typeorm';
import logger from '../logger';
import { ProjectGuardService } from './project-guard.service';

/**
 * The rights the creator of a file needs for an operation that requires
 * `rights`: the Create it took to upload the file, held on its mission now.
 */
export function creatorRights(rights: AccessGroupRights): AccessGroupRights {
    return Math.min(rights, AccessGroupRights.CREATE);
}

/** The highest right any of its files needs, per mission. */
function rightsPerMission(
    files: FileEntity[],
    requiredFor: (file: FileEntity) => AccessGroupRights,
): Map<string, { projectUuid: string; rights: AccessGroupRights }> {
    const missions = new Map<
        string,
        { projectUuid: string; rights: AccessGroupRights }
    >();
    for (const file of files) {
        if (file.mission?.project === undefined)
            throw new Error('File has no mission or project');
        const required = requiredFor(file);
        const mission = missions.get(file.mission.uuid);
        missions.set(file.mission.uuid, {
            projectUuid: file.mission.project.uuid,
            rights: Math.max(mission?.rights ?? required, required),
        });
    }
    return missions;
}

@Injectable()
export class FileGuardService {
    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        private projectGuardService: ProjectGuardService,
        private missionGuardService: MissionGuardService,
    ) {}

    async canAccessFile(
        user: UserEntity,
        fileUUID: string,
        rights: AccessGroupRights = AccessGroupRights.READ,
    ) {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!fileUUID || !user) {
            logger.error(
                `FileGuard: File UUID (${fileUUID}) or User (${user.uuid}) not provided. Requesting ${rights.toString()} access.`,
            );
            return false;
        }

        if (isAdmin(user)) {
            return true;
        }
        const file = await this.fileRepository.findOne({
            where: {
                uuid: await resolveUploadedFileUuid(
                    this.fileRepository.manager,
                    fileUUID,
                ),
            },
            relations: {
                mission: {
                    project: true,
                },

                creator: true,
            },
        });

        if (!file) return false;

        if (file.mission === undefined) throw new Error('File has no mission');
        if (file.mission.project === undefined)
            throw new Error('File has no project');

        // the key's limit applies to the operation, not to the lower right a
        // file's creator needs for it
        if (
            !keyScopeAllowsMission(
                file.mission.project.uuid,
                file.mission.uuid,
                rights,
            )
        ) {
            return false;
        }
        const required =
            file.creator?.uuid === user.uuid ? creatorRights(rights) : rights;
        const canAccessProject =
            await this.projectGuardService.canAccessProject(
                user,
                file.mission.project.uuid,
                required,
            );
        if (canAccessProject) {
            return true;
        }
        return this.missionGuardService.canAccessMission(
            user,
            file.mission.uuid,
            required,
        );
    }

    async canAccessFileByName(
        user: UserEntity,
        filename: string,
        rights: AccessGroupRights = AccessGroupRights.READ,
    ) {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!filename || !user) {
            logger.error(
                `FileGuard: Filename (${filename}) or User (${user.uuid}) not provided. Requesting ${rights.toString()} access.`,
            );
            return false;
        }
        const file = await this.fileRepository.findOneOrFail({
            where: { filename: filename },
        });
        return this.canAccessFile(user, file.uuid, rights);
    }

    async canKeyAccessFileByName(
        apikey: ApiKeyEntity,
        filename: string,
        rights: AccessGroupRights = AccessGroupRights.READ,
    ) {
        if (filename === '') {
            logger.error(
                `FileGuard: Filename (${filename}) not provided. Requesting ${rights.toString()} access.`,
            );
            return false;
        }
        const file = await this.fileRepository.findOneOrFail({
            where: { filename: filename },
        });
        return this.canKeyAccessFile(apikey, file.uuid, rights);
    }

    /**
     * An API key belongs to one mission. It only has rights on the files of
     * that mission, like on everything else (listing, uploads, triggers).
     */
    async canKeyAccessFile(
        apiKey: ApiKeyEntity,
        fileUUID: string,
        rights: AccessGroupRights = AccessGroupRights.READ,
    ) {
        const file = await this.fileRepository.findOne({
            where: {
                uuid: await resolveUploadedFileUuid(
                    this.fileRepository.manager,
                    fileUUID,
                ),
            },
            relations: { mission: true },
        });
        if (!file) return false;
        if (file.mission === undefined) throw new Error('File has no mission');

        return (
            apiKey.mission.uuid === file.mission.uuid && apiKey.rights >= rights
        );
    }

    /**
     * Like {@link canAccessFile} for many files at once. The rights are
     * checked once per project and mission, not once per file, so the cost
     * does not grow with the number of files of a mission.
     */
    async canAccessFiles(
        user: UserEntity,
        fileUUIDs: string[],
        rights: AccessGroupRights = AccessGroupRights.READ,
        { creatorRightsApply = true }: { creatorRightsApply?: boolean } = {},
    ): Promise<boolean> {
        if (fileUUIDs.length === 0) return false;
        if (isAdmin(user)) return true;

        const files = await this.findFiles(fileUUIDs, {
            mission: { project: true },
            creator: true,
        });
        if (!files) return false;

        for (const { projectUuid, uuid } of files.map((file) => ({
            projectUuid: file.mission?.project?.uuid ?? '',
            uuid: file.mission?.uuid ?? '',
        }))) {
            // as in canAccessFile, without the creator's lower right
            if (!keyScopeAllowsMission(projectUuid, uuid, rights)) return false;
        }

        const missions = rightsPerMission(files, (file) =>
            creatorRightsApply && file.creator?.uuid === user.uuid
                ? creatorRights(rights)
                : rights,
        );

        // the highest right any of its missions needs, per project
        const projects = new Map<string, AccessGroupRights>();
        for (const { projectUuid, rights: required } of missions.values()) {
            projects.set(
                projectUuid,
                Math.max(projects.get(projectUuid) ?? required, required),
            );
        }

        for (const [projectUuid, required] of projects) {
            if (
                await this.projectGuardService.canAccessProject(
                    user,
                    projectUuid,
                    required,
                )
            ) {
                for (const [missionUuid, mission] of missions) {
                    if (mission.projectUuid === projectUuid)
                        missions.delete(missionUuid);
                }
            }
        }

        for (const [missionUuid, mission] of missions) {
            if (
                !(await this.missionGuardService.canAccessMission(
                    user,
                    missionUuid,
                    mission.rights,
                ))
            ) {
                return false;
            }
        }
        return true;
    }

    /**
     * Moving files takes them out of their missions, so it needs Delete there
     * whoever created them, and Create on the target mission.
     */
    async canMoveFiles(
        user: UserEntity,
        fileUUIDs: string[],
        targetMissionUuid: string,
    ): Promise<boolean> {
        const canDeleteFiles = await this.canAccessFiles(
            user,
            fileUUIDs,
            AccessGroupRights.DELETE,
            { creatorRightsApply: false },
        );
        if (!canDeleteFiles) return false;
        return this.missionGuardService.canAccessMission(
            user,
            targetMissionUuid,
            AccessGroupRights.CREATE,
        );
    }

    /** Like {@link canKeyAccessFile} for many files at once. */
    async canKeyAccessFiles(
        apiKey: ApiKeyEntity,
        fileUUIDs: string[],
        rights: AccessGroupRights = AccessGroupRights.READ,
    ): Promise<boolean> {
        if (fileUUIDs.length === 0 || apiKey.rights < rights) return false;
        const files = await this.findFiles(fileUUIDs, { mission: true });
        return (
            files?.every((file) => {
                if (file.mission === undefined)
                    throw new Error('File has no mission');
                return file.mission.uuid === apiKey.mission.uuid;
            }) ?? false
        );
    }

    /**
     * The files the uuids name, or `undefined` if one of them names none. A
     * uuid may also name an upload or a version, as for a single file.
     */
    private async findFiles(
        uuids: string[],
        relations: FindOptionsRelations<FileEntity>,
    ): Promise<FileEntity[] | undefined> {
        const requested = [...new Set(uuids)];
        const files = await this.fileRepository.find({
            where: { uuid: In(requested) },
            relations,
        });

        const found = new Set(files.map((file) => file.uuid));
        const others = requested.filter((uuid) => !found.has(uuid));
        if (others.length === 0) return files;

        const resolved = await this.resolveFileUuids(others);
        const more = await this.fileRepository.find({
            where: { uuid: In([...new Set(resolved)]) },
            relations,
        });
        const foundMore = new Set(more.map((file) => file.uuid));
        if (!resolved.every((uuid) => foundMore.has(uuid))) return undefined;
        return [...files, ...more];
    }

    /**
     * The file uuid of every uuid naming an upload or a version, like
     * `resolveUploadedFileUuid` for a single one, in two queries for all.
     */
    private async resolveFileUuids(uuids: string[]): Promise<string[]> {
        const manager = this.fileRepository.manager;
        const uploads = await manager.find(UploadEntity, {
            where: { uuid: In(uuids) },
            relations: { file: true },
            loadEagerRelations: false,
        });
        const versions = await manager.find(FileVersionEntity, {
            where: { uuid: In(uuids) },
            select: { uuid: true, fileUuid: true },
        });
        const byUpload = new Map(
            uploads.map((upload) => [upload.uuid, upload.file?.uuid]),
        );
        const byVersion = new Map(
            versions.map((version) => [version.uuid, version.fileUuid]),
        );
        return uuids.map(
            (uuid) => byUpload.get(uuid) ?? byVersion.get(uuid) ?? uuid,
        );
    }
}
