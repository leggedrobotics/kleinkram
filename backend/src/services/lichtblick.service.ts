import { MissionGuardService } from '@/endpoints/auth/mission-guard.service';
import { ProjectGuardService } from '@/services/project-guard.service';
import {
    CreateLichtblickLayoutDto,
    LichtblickLayoutDto,
    LichtblickLayoutPermission,
    LichtblickTokenDto,
    UpdateLichtblickLayoutDto,
} from '@kleinkram/api-dto';
import { LichtblickLayoutFavoriteEntity } from '@kleinkram/backend-common/entities/lichtblick/lichtblick-layout-favorite.entity';
import { LichtblickLayoutEntity } from '@kleinkram/backend-common/entities/lichtblick/lichtblick-layout.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import { AccessGroupRights } from '@kleinkram/shared';
import {
    ForbiddenException,
    Injectable,
    NotFoundException,
    UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import jwt from 'jsonwebtoken';
import { Repository } from 'typeorm';
import { signingKey } from './signing-keys';

const TOKEN_LIFETIME_SECONDS = 15 * 60;

/** What a Lichtblick token says about the request it comes with. */
export interface LichtblickCaller {
    user: UserEntity;
    missionUuid: string;
    projectUuid: string;
}

interface TokenClaims {
    sub: string;
    mission: string;
    project: string;
}

/**
 * Backs Lichtblick's remote layout API with layouts shared per project.
 *
 * Lichtblick runs on an origin of its own and authenticates with a token the
 * Kleinkram frontend hands it. The token only names the user and the mission
 * it was issued for; rights are checked on every request, so revoking access
 * takes effect at once.
 */
@Injectable()
export class LichtblickService {
    private readonly tokenKey = signingKey('lichtblick-layouts');

    constructor(
        @InjectRepository(LichtblickLayoutEntity)
        private readonly layoutRepository: Repository<LichtblickLayoutEntity>,
        @InjectRepository(LichtblickLayoutFavoriteEntity)
        private readonly favoriteRepository: Repository<LichtblickLayoutFavoriteEntity>,
        @InjectRepository(MissionEntity)
        private readonly missionRepository: Repository<MissionEntity>,
        @InjectRepository(UserEntity)
        private readonly userRepository: Repository<UserEntity>,
        private readonly missionGuardService: MissionGuardService,
        private readonly projectGuardService: ProjectGuardService,
    ) {}

    /** A token for the layouts of the mission's project; the caller can read the mission. */
    async createToken(
        user: UserEntity,
        missionUuid: string,
    ): Promise<LichtblickTokenDto> {
        const mission = await this.missionRepository.findOne({
            where: { uuid: missionUuid },
            relations: { project: true },
        });
        const projectUuid = mission?.project?.uuid;
        if (projectUuid === undefined) {
            throw new NotFoundException('Mission not found');
        }
        const claims: TokenClaims = {
            sub: user.uuid,
            mission: missionUuid,
            project: projectUuid,
        };
        const token = jwt.sign(claims, this.tokenKey, {
            algorithm: 'HS256',
            expiresIn: TOKEN_LIFETIME_SECONDS,
        });
        return {
            token,
            expiresIn: TOKEN_LIFETIME_SECONDS,
            workspace: projectUuid,
        };
    }

    /**
     * The caller behind an `Authorization: Bearer` header, if the token is
     * valid, the user can still read the mission it was issued for, and the
     * mission is still in the project whose layouts the token opens.
     */
    async authenticate(
        authorization: string | undefined,
    ): Promise<LichtblickCaller> {
        const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
        if (token === undefined) throw new UnauthorizedException();

        let claims: TokenClaims;
        try {
            claims = jwt.verify(token, this.tokenKey, {
                algorithms: ['HS256'],
            }) as TokenClaims;
        } catch {
            throw new UnauthorizedException();
        }

        const user = await this.userRepository.findOneBy({ uuid: claims.sub });
        if (!user) throw new UnauthorizedException();
        if (
            !(await this.missionGuardService.canAccessMission(
                user,
                claims.mission,
                AccessGroupRights.READ,
            ))
        ) {
            throw new UnauthorizedException();
        }
        const mission = await this.missionRepository.findOne({
            where: { uuid: claims.mission },
            relations: { project: true },
        });
        if (mission?.project?.uuid !== claims.project) {
            throw new UnauthorizedException();
        }
        return {
            user,
            missionUuid: claims.mission,
            projectUuid: claims.project,
        };
    }

    async listLayouts(
        caller: LichtblickCaller,
        workspace: string,
    ): Promise<LichtblickLayoutDto[]> {
        this.assertWorkspace(caller, workspace);
        const layouts = await this.layoutRepository.find({
            where: { project: { uuid: caller.projectUuid } },
            order: { createdAt: 'ASC' },
        });
        const permission = await this.permissionOf(caller);
        return layouts.map((layout) =>
            this.toDto(layout, caller.projectUuid, permission),
        );
    }

    /**
     * Shares a layout with the project. Sharing a layout again (same
     * `layoutId`) updates it instead of creating a second copy.
     */
    async createLayout(
        caller: LichtblickCaller,
        workspace: string,
        body: CreateLichtblickLayoutDto,
    ): Promise<LichtblickLayoutDto> {
        this.assertWorkspace(caller, workspace);
        await this.assertCanWrite(caller);

        const existing = await this.layoutRepository.findOne({
            where: {
                project: { uuid: caller.projectUuid },
                layoutId: body.layoutId,
            },
        });
        const layout =
            existing ??
            this.layoutRepository.create({
                layoutId: body.layoutId,
                project: { uuid: caller.projectUuid },
                creator: { uuid: caller.user.uuid },
            });
        layout.name = body.name;
        layout.data = body.data;
        const saved = await this.layoutRepository.save(layout);
        return this.toDto(
            await this.reload(saved.uuid),
            caller.projectUuid,
            LichtblickLayoutPermission.ORG_WRITE,
        );
    }

    async updateLayout(
        caller: LichtblickCaller,
        layoutUuid: string,
        body: UpdateLichtblickLayoutDto,
    ): Promise<LichtblickLayoutDto> {
        const layout = await this.findInProject(caller, layoutUuid);
        await this.assertCanWrite(caller);
        if (body.name !== undefined) layout.name = body.name;
        if (body.data !== undefined) layout.data = body.data;
        await this.layoutRepository.save(layout);
        return this.toDto(
            await this.reload(layout.uuid),
            caller.projectUuid,
            LichtblickLayoutPermission.ORG_WRITE,
        );
    }

    /** Whether the layout existed. */
    async deleteLayout(
        caller: LichtblickCaller,
        workspace: string,
        layoutUuid: string,
    ): Promise<boolean> {
        this.assertWorkspace(caller, workspace);
        await this.assertCanWrite(caller);
        const result = await this.layoutRepository.delete({
            uuid: layoutUuid,
            project: { uuid: caller.projectUuid },
        });
        return (result.affected ?? 0) > 0;
    }

    /** The caller's stars on layouts of the token's project. */
    async listFavorites(caller: LichtblickCaller): Promise<string[]> {
        const favorites = await this.favoriteRepository.find({
            where: {
                user: { uuid: caller.user.uuid },
                layout: { project: { uuid: caller.projectUuid } },
            },
            relations: { layout: true },
            order: { createdAt: 'ASC' },
        });
        return favorites.flatMap((favorite) =>
            favorite.layout ? [favorite.layout.uuid] : [],
        );
    }

    async addFavorite(
        caller: LichtblickCaller,
        layoutUuid: string,
    ): Promise<void> {
        await this.findInProject(caller, layoutUuid);
        await this.favoriteRepository
            .createQueryBuilder()
            .insert()
            .values({
                user: { uuid: caller.user.uuid },
                layout: { uuid: layoutUuid },
            })
            .orIgnore()
            .execute();
    }

    async removeFavorite(
        caller: LichtblickCaller,
        layoutUuid: string,
    ): Promise<void> {
        await this.findInProject(caller, layoutUuid);
        await this.favoriteRepository.delete({
            user: { uuid: caller.user.uuid },
            layout: { uuid: layoutUuid },
        });
    }

    /** Lichtblick names the project in the path; it must be the token's. */
    private assertWorkspace(caller: LichtblickCaller, workspace: string): void {
        if (workspace.toLowerCase() !== caller.projectUuid.toLowerCase()) {
            throw new ForbiddenException(
                'The token is not valid for this workspace',
            );
        }
    }

    private async assertCanWrite(caller: LichtblickCaller): Promise<void> {
        if (
            !(await this.projectGuardService.canAccessProject(
                caller.user,
                caller.projectUuid,
                AccessGroupRights.WRITE,
            ))
        ) {
            throw new ForbiddenException(
                'Changing shared layouts needs write access to the project',
            );
        }
    }

    private async permissionOf(
        caller: LichtblickCaller,
    ): Promise<LichtblickLayoutPermission> {
        return (await this.projectGuardService.canAccessProject(
            caller.user,
            caller.projectUuid,
            AccessGroupRights.WRITE,
        ))
            ? LichtblickLayoutPermission.ORG_WRITE
            : LichtblickLayoutPermission.ORG_READ;
    }

    private async findInProject(
        caller: LichtblickCaller,
        layoutUuid: string,
    ): Promise<LichtblickLayoutEntity> {
        const layout = await this.layoutRepository.findOne({
            where: { uuid: layoutUuid, project: { uuid: caller.projectUuid } },
        });
        if (!layout) throw new NotFoundException('Layout not found');
        return layout;
    }

    /** Read back, so `updatedAt` is exactly what later lists return. */
    private async reload(uuid: string): Promise<LichtblickLayoutEntity> {
        return this.layoutRepository.findOneOrFail({ where: { uuid } });
    }

    private toDto(
        layout: LichtblickLayoutEntity,
        projectUuid: string,
        permission: LichtblickLayoutPermission,
    ): LichtblickLayoutDto {
        return {
            id: layout.uuid,
            layoutId: layout.layoutId,
            name: layout.name,
            data: layout.data,
            workspace: projectUuid,
            permission,
            createdAt: layout.createdAt.toISOString(),
            updatedAt: layout.updatedAt.toISOString(),
        };
    }
}
