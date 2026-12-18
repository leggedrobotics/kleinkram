import { isAdmin } from '@/endpoints/auth/key-scope';
import {
    MyAccessDto,
    MyAccessScope,
    MyAccessSourceDto,
} from '@kleinkram/api-dto';
import { MissionAccessEntity } from '@kleinkram/backend-common/entities/auth/mission-access.entity';
import { ProjectAccessEntity } from '@kleinkram/backend-common/entities/auth/project-access.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import {
    AccessGroupRights,
    AccessGroupType,
    PUBLIC_ACCESS_RIGHTS,
    UserRole,
} from '@kleinkram/shared';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { ACTIVE_GRANT, ACTIVE_MEMBERSHIP } from './membership-filters';

interface Requester {
    uuid: string;
    role?: UserRole;
}

interface SourceRow {
    rights: string;
    groupUuid: string;
    groupName: string;
    groupType: AccessGroupType;
    grantEnd: Date | null;
    membershipEnd: Date | null;
}

/**
 * The current user's own rights on a project or mission, with the grants they
 * come from. The rules match `project_access_view_entity` and
 * `mission_access_view_entity`, which the guards check: only active grants and
 * memberships count, and the public group gives READ to every user.
 */
@Injectable()
export class MyAccessService {
    constructor(
        @InjectRepository(ProjectAccessEntity)
        private readonly projectAccessRepository: Repository<ProjectAccessEntity>,
        @InjectRepository(MissionAccessEntity)
        private readonly missionAccessRepository: Repository<MissionAccessEntity>,
        @InjectRepository(MissionEntity)
        private readonly missionRepository: Repository<MissionEntity>,
    ) {}

    async forProject(
        projectUuid: string,
        user: Requester,
    ): Promise<MyAccessDto> {
        const sources = await this.projectSources(projectUuid, user.uuid);
        return summarize(sources, user);
    }

    async forMission(
        missionUuid: string,
        user: Requester,
    ): Promise<MyAccessDto> {
        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: missionUuid },
            relations: { project: true },
            select: { uuid: true, project: { uuid: true } },
        });
        const [projectSources, missionSources] = await Promise.all([
            this.projectSources(mission.project?.uuid ?? '', user.uuid),
            this.missionSources(missionUuid, user.uuid),
        ]);
        return summarize([...missionSources, ...projectSources], user);
    }

    private async projectSources(
        projectUuid: string,
        userUuid: string,
    ): Promise<MyAccessSourceDto[]> {
        const query = this.projectAccessRepository
            .createQueryBuilder('grant')
            .where('grant.project = :projectUuid', { projectUuid })
            .andWhere(ACTIVE_GRANT('grant'));
        const rows = await selectGroupAndMembership(
            query,
            userUuid,
            'grant.expirationDate',
        )
            // the public group has no membership rows: every user is in it
            .andWhere(
                '(accessGroup.type = :publicType OR membership.uuid IS NOT NULL)',
                { publicType: AccessGroupType.PUBLIC },
            )
            .getRawMany<SourceRow>();
        return rows.map((row) => toSource(row, 'project'));
    }

    private async missionSources(
        missionUuid: string,
        userUuid: string,
    ): Promise<MyAccessSourceDto[]> {
        const query = this.missionAccessRepository
            .createQueryBuilder('grant')
            .where('grant.mission = :missionUuid', { missionUuid });
        // mission grants have no end date
        const rows = await selectGroupAndMembership(query, userUuid, 'NULL')
            .andWhere('membership.uuid IS NOT NULL')
            .getRawMany<SourceRow>();
        return rows.map((row) => toSource(row, 'mission'));
    }
}

const selectGroupAndMembership = <T extends { rights: AccessGroupRights }>(
    query: SelectQueryBuilder<T>,
    userUuid: string,
    grantEndSelection: string,
): SelectQueryBuilder<T> =>
    query
        .innerJoin('grant.accessGroup', 'accessGroup')
        .leftJoin(
            'accessGroup.memberships',
            'membership',
            `"membership"."userUuid" = :userUuid AND ${ACTIVE_MEMBERSHIP('membership')}`,
            { userUuid },
        )
        .select('grant.rights', 'rights')
        .addSelect('accessGroup.uuid', 'groupUuid')
        .addSelect('accessGroup.name', 'groupName')
        .addSelect('accessGroup.type', 'groupType')
        .addSelect(grantEndSelection, 'grantEnd')
        .addSelect('membership.expirationDate', 'membershipEnd');

const toSource = (row: SourceRow, scope: MyAccessScope): MyAccessSourceDto => {
    const isPublic = row.groupType === AccessGroupType.PUBLIC;
    return {
        // the public group gives READ whatever its row stores, as in the view
        rights: isPublic
            ? PUBLIC_ACCESS_RIGHTS
            : (Number.parseInt(row.rights, 10) as AccessGroupRights),
        scope,
        accessGroupUuid: row.groupUuid,
        accessGroupName: row.groupName,
        accessGroupType: row.groupType,
        expiresAt: earliest(row.grantEnd, row.membershipEnd),
    };
};

const earliest = (a: Date | null, b: Date | null): Date | null => {
    if (a === null) return b;
    if (b === null) return a;
    return a < b ? a : b;
};

const summarize = (
    sources: MyAccessSourceDto[],
    user: Requester,
): MyAccessDto => {
    const callerIsAdmin = isAdmin(user);
    // eslint-disable-next-line unicorn/no-array-sort
    const sorted = [...sources].sort((a, b) => b.rights - a.rights);
    const rights = callerIsAdmin
        ? AccessGroupRights._ADMIN
        : (sorted[0]?.rights ?? AccessGroupRights.READ);
    return { rights, isAdmin: callerIsAdmin, sources: sorted };
};
