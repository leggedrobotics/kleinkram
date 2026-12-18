import {
    ACCESS_SOURCE_METADATA_KEY,
    AccessSource,
    resolveAccessUuid,
} from '@/endpoints/auth/access-source';
import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { ProjectGuardService } from '@/services/project-guard.service';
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

@Injectable()
export class MissionAccessGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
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

        // The mission uuid is read from exactly the location the route declared.
        // Falling back to another location would let a caller authorize against
        // a different mission than the one the handler actually operates on.
        const missionUUID = resolveAccessUuid(this.reflector, context, request);

        if (!missionUUID) {
            return false; // Deny access if UUID not provided
        }

        if (apiKey) {
            return this.missionGuardService.canKeyAccessMission(
                apiKey,
                missionUUID,
                requiredRight,
            );
        }

        return this.missionGuardService.canAccessMission(
            user,
            missionUUID,
            requiredRight,
        );
    }
}

/** Metadata key under which a route declares how many missions one request may list. */
export const MAX_MISSIONS_METADATA_KEY = 'maxMissions';

/**
 * Requires the rights of the route on every mission the request body lists
 * under the key of the route's `fromBody` access source.
 */
@Injectable()
export class MissionsAccessGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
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

        const listed = readUuidArray(request.body, source.key);
        if (!listed || listed.length === 0) return false;
        const missionUUIDs = [...new Set(listed)];

        const maxMissions = this.reflector.get<number | undefined>(
            MAX_MISSIONS_METADATA_KEY,
            context.getHandler(),
        );
        if (maxMissions === undefined) return false;
        if (missionUUIDs.length > maxMissions) {
            throw new BadRequestException(
                `${source.key} must contain no more than ${String(maxMissions)} elements`,
            );
        }

        if (apiKey) {
            return missionUUIDs.every((missionUUID) =>
                this.missionGuardService.canKeyAccessMission(
                    apiKey,
                    missionUUID,
                    requiredRight,
                ),
            );
        }

        const allowed = await Promise.all(
            missionUUIDs.map((missionUUID) =>
                this.missionGuardService.canAccessMission(
                    user,
                    missionUUID,
                    requiredRight,
                ),
            ),
        );
        return allowed.every(Boolean);
    }
}

@Injectable()
export class DeleteMetadataGuard extends BaseGuard {
    constructor(
        private missionGuardService: MissionGuardService,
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
            ) ?? AccessGroupRights.DELETE;

        const metadataUuid = resolveAccessUuid(
            this.reflector,
            context,
            request,
        );

        if (!metadataUuid) {
            return false; // Deny access if metadata UUID not provided
        }

        if (apiKey) {
            return this.missionGuardService.canKeyAccessMetadataMission(
                apiKey,
                metadataUuid,
                requiredRight,
            );
        }
        return this.missionGuardService.canAccessMetadataMission(
            user,
            metadataUuid,
            requiredRight === AccessGroupRights.DELETE
                ? AccessGroupRights.WRITE
                : requiredRight,
        );
    }
}

@Injectable()
export class MoveMissionToProjectGuard extends BaseGuard {
    constructor(
        private projectGuardService: ProjectGuardService,
        private missionGuardService: MissionGuardService,
    ) {
        super();
    }

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const { user, apiKey, request } = await this.getUser(context);

        // `POST /missions/:uuid/move?projectUUID=...`: the mission is always the
        // route parameter, the target project always the query parameter.
        const params = request.params as { uuid?: string } | undefined;
        const missionUUID = params?.uuid;
        const projectUUID = request.query.projectUUID as string | undefined;

        if (!missionUUID || !projectUUID) {
            return false; // Deny access if required parameters not provided
        }

        if (apiKey) {
            throw new UnauthorizedException('CLI Keys cannot move missions');
        }
        return (
            (await this.projectGuardService.canAccessProject(
                user,
                projectUUID,
                AccessGroupRights.CREATE,
            )) &&
            (await this.missionGuardService.canAccessMission(
                user,
                missionUUID,
                AccessGroupRights.DELETE,
            ))
        );
    }
}
