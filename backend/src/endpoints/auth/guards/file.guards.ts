import {
    ACCESS_SOURCE_METADATA_KEY,
    AccessSource,
    resolveAccessUuid,
} from '@/endpoints/auth/access-source';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { FileGuardService } from '@/services/file-guard.service';
import { AccessGroupRights } from '@kleinkram/shared';
import {
    BadRequestException,
    ExecutionContext,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BaseGuard } from './base.guards';
import { readUuidArray } from './body-fields';

interface FileBody {
    fileUUIDs?: string[];
    missionUUID?: string;
}

@Injectable()
export class FileAccessGuard extends BaseGuard {
    constructor(
        private fileGuardService: FileGuardService,
        private reflector: Reflector,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const requiredRight =
            this.reflector.get<AccessGroupRights | undefined>(
                'accessRight',
                context.getHandler(),
            ) ?? AccessGroupRights.READ;

        // The file uuid is read from exactly the location the route declared.
        // Falling back to another location would let a caller authorize against
        // a different file than the one the handler actually operates on.
        const fileUUID = resolveAccessUuid(this.reflector, context, request);

        if (!fileUUID) {
            return false; // Deny access if UUID not provided
        }

        if (apiKey) {
            return this.fileGuardService.canKeyAccessFile(
                apiKey,
                fileUUID,
                requiredRight,
            );
        }
        return this.fileGuardService.canAccessFile(
            user,
            fileUUID,
            requiredRight,
        );
    }
}

/** Metadata key under which a route declares how many files one request may list. */
export const MAX_FILES_METADATA_KEY = 'maxFiles';

/**
 * Requires the rights of the route on every file the request body lists under
 * the key of the route's `fromBody` access source.
 */
@Injectable()
export class FilesAccessGuard extends BaseGuard {
    constructor(
        private fileGuardService: FileGuardService,
        private reflector: Reflector,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        const requiredRight =
            this.reflector.get<AccessGroupRights | undefined>(
                'accessRight',
                context.getHandler(),
            ) ?? AccessGroupRights.READ;
        const source = this.reflector.get<AccessSource | undefined>(
            ACCESS_SOURCE_METADATA_KEY,
            context.getHandler(),
        );
        if (source?.from !== 'body') return false;

        const fileUUIDs = readUuidArray(request.body, source.key);
        if (!fileUUIDs || fileUUIDs.length === 0) return false;

        const maxFiles = this.reflector.get<number | undefined>(
            MAX_FILES_METADATA_KEY,
            context.getHandler(),
        );
        if (maxFiles === undefined) return false;
        if (fileUUIDs.length > maxFiles) {
            throw new BadRequestException(
                `${source.key} must contain no more than ${String(maxFiles)} elements`,
            );
        }

        if (apiKey) {
            return this.fileGuardService.canKeyAccessFiles(
                apiKey,
                fileUUIDs,
                requiredRight,
            );
        }
        return this.fileGuardService.canAccessFiles(
            user,
            fileUUIDs,
            requiredRight,
        );
    }
}

@Injectable()
export class MoveFilesGuard extends BaseGuard {
    constructor(
        private fileGuardService: FileGuardService,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        // `PATCH /files`: both the moved files and the target mission are only
        // ever read from the request body.
        const body = request.body as FileBody | undefined;
        const fileUUIDs = readUuidArray(body, 'fileUUIDs');
        const missionUUID = body?.missionUUID;

        if (!fileUUIDs || fileUUIDs.length === 0 || !missionUUID) {
            return false; // Deny access if required parameters not provided
        }

        if (apiKey) {
            throw new UnauthorizedException('CLI Keys cannot move files');
        }
        const canDeleteFiles = await this.fileGuardService.canAccessFiles(
            user,
            fileUUIDs,
            AccessGroupRights.DELETE,
        );

        if (!canDeleteFiles) {
            return false;
        }
        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            AccessGroupRights.CREATE,
        );
    }
}

@Injectable()
export class CopyFilesGuard extends BaseGuard {
    constructor(
        private fileGuardService: FileGuardService,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        // `POST /files/copy`: both the copied files and the target mission are only
        // ever read from the request body.
        const body = request.body as FileBody | undefined;
        const fileUUIDs = readUuidArray(body, 'fileUUIDs');
        const missionUUID = body?.missionUUID;

        if (!fileUUIDs || fileUUIDs.length === 0 || !missionUUID) {
            return false; // Deny access if required parameters not provided
        }

        if (apiKey) {
            throw new UnauthorizedException('CLI Keys cannot copy files');
        }
        const canReadFiles = await this.fileGuardService.canAccessFiles(
            user,
            fileUUIDs,
            AccessGroupRights.READ,
        );

        if (!canReadFiles) {
            return false;
        }
        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            AccessGroupRights.CREATE,
        );
    }
}
