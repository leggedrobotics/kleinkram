import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { ApiKeyEntity } from '@kleinkram/backend-common';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UploadEntity } from '@kleinkram/backend-common/entities/file/upload.entity';
import { resolveUploadedFileUuid } from '@kleinkram/backend-common/entities/file/upload.helpers';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { AccessGroupRights, UserRole } from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsRelations, In, Repository } from 'typeorm';
import logger from '../logger';
import { ProjectGuardService } from './project-guard.service';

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

        if (user.role === UserRole.ADMIN) {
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

        if (file.creator?.uuid === user.uuid) {
            return true;
        }
        const canAccessProject =
            await this.projectGuardService.canAccessProject(
                user,
                file.mission.project.uuid,
                rights,
            );
        if (canAccessProject) {
            return true;
        }
        return this.missionGuardService.canAccessMission(
            user,
            file.mission.uuid,
            rights,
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
    ): Promise<boolean> {
        if (fileUUIDs.length === 0) return false;
        if (user.role === UserRole.ADMIN) return true;

        const files = await this.findFiles(fileUUIDs, {
            mission: { project: true },
            creator: true,
        });
        if (!files) return false;

        // project uuid of every mission that holds a file the user did not create
        const missions = new Map<string, string>();
        for (const file of files) {
            if (file.creator?.uuid === user.uuid) continue;
            if (file.mission?.project === undefined)
                throw new Error('File has no mission or project');
            missions.set(file.mission.uuid, file.mission.project.uuid);
        }

        for (const projectUuid of new Set(missions.values())) {
            if (
                await this.projectGuardService.canAccessProject(
                    user,
                    projectUuid,
                    rights,
                )
            ) {
                for (const [missionUuid, project] of missions) {
                    if (project === projectUuid) missions.delete(missionUuid);
                }
            }
        }

        for (const missionUuid of missions.keys()) {
            if (
                !(await this.missionGuardService.canAccessMission(
                    user,
                    missionUuid,
                    rights,
                ))
            ) {
                return false;
            }
        }
        return true;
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
