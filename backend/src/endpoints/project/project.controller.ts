import {
    ApiCreatedResponse,
    ApiOkResponse,
    ApiResponse,
    OutputDto,
} from '@/decorators';
import { projectEntityToDto } from '@/serialization';
import { AccessModificationService } from '@/services/access-modification.service';
import { AccessQueryService } from '@/services/access-query.service';
import { MetadataService } from '@/services/metadata.service';
import { ProjectGuardService } from '@/services/project-guard.service';
import { ProjectReadmeService } from '@/services/project-readme.service';
import { ProjectService } from '@/services/project.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import { QueryTake } from '@/validation/query-decorators';
import {
    AddUserToProjectDto,
    AuditLogPageQueryDto,
    CopyMetadataTypesDto,
    CreateMetadataTypeDto,
    CreateProject,
    DefaultRights,
    DeleteProjectResponseDto,
    MetadataTypeDto,
    ProjectAccessDto,
    ProjectAccessListDto,
    ProjectDto,
    ProjectQueryDto,
    ProjectReadmeDto,
    ProjectsDto,
    ProjectStarDto,
    ProjectWithRequiredMetadataTypesDto,
    RecentProjectsDto,
    RemoveMetadataTypeDto,
    SystemAuditLogDto,
    UpdateMetadataTypeDto,
    UpdateMetadataTypesBodyDto,
    UpdateMetadataTypesDto,
    UpdateProject,
    UpdateProjectReadmeDto,
} from '@kleinkram/api-dto';
import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    ParseArrayPipe,
    Patch,
    Post,
    Put,
    Query,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { actionKeyOf, AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    CanCreate,
    CanDeleteProject,
    CanReadProject,
    CanWriteProject,
    LoggedIn,
    NoApiKeys,
    UserOnly,
    UserOrPersonalKey,
} from '../auth/roles.decorator';

@Controller(['projects'])
export class ProjectController {
    constructor(
        private readonly projectService: ProjectService,
        private readonly projectReadmeService: ProjectReadmeService,
        private readonly accessQueryService: AccessQueryService,
        private readonly accessModificationService: AccessModificationService,
        private readonly metadataService: MetadataService,
        private readonly projectGuardService: ProjectGuardService,
        private readonly auditLogService: SystemAuditLogService,
    ) {}

    @Post()
    @CanCreate()
    @ApiCreatedResponse({
        description: 'Returns the created project',
        type: ProjectDto,
    })
    async createProject(
        @Body() dto: CreateProject,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectDto> {
        return this.projectService.create(dto, user);
    }

    @Get('recent')
    @UserOnly()
    @ApiOperation({
        summary: 'Get recent projects',
        description:
            'Get the most recent projects the current user has access to',
    })
    @ApiOkResponse({
        description: 'Returns the most recent projects',
        type: RecentProjectsDto,
    })
    async getRecentProjects(
        @QueryTake('take') take: number,
        @AddUser() user: AuthHeader,
    ): Promise<RecentProjectsDto> {
        const projects = await this.projectService.getRecentProjects(
            take,
            user.user,
        );

        return {
            data: projects,
            count: projects.length,
            skip: 0,
            take: projects.length,
        };
    }

    @Get('default-rights')
    @LoggedIn()
    @ApiOperation({
        summary: 'Get default rights',
        description: `Get the default rights for a project, the default rights
        are the rights that should be assigned to a new project upon creation`,
    })
    @ApiOkResponse({
        description: 'Returns the default rights for a project',
        type: DefaultRights,
    })
    async getDefaultRights(
        @AddUser() user: AuthHeader,
    ): Promise<DefaultRights> {
        return this.projectService.getDefaultRights(user);
    }

    @Get(':uuid')
    @CanReadProject()
    @ApiOkResponse({
        description: 'Returns the project macthing the uuid.',
        type: ProjectWithRequiredMetadataTypesDto,
    })
    async getProjectById(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectWithRequiredMetadataTypesDto> {
        return this.projectService.findOne(uuid, user.user.uuid);
    }

    @Put(':uuid')
    @CanWriteProject()
    @ApiOkResponse({
        description: 'Returns the updated project',
        type: ProjectDto,
    })
    async updateProject(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: UpdateProject,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectDto> {
        return this.projectService.update(uuid, dto, user.user.uuid);
    }

    @Delete(':uuid')
    @CanDeleteProject()
    @ApiResponse({
        description: 'Project deleted',
        status: 204,
        type: DeleteProjectResponseDto,
    })
    @OutputDto(null) // TODO: add proper output dto
    async deleteProject(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<void> {
        return this.projectService.deleteProject(uuid, user.user);
    }

    @Get(':uuid/audit-log')
    @CanWriteProject()
    @ApiOperation({
        summary: "Read a project's audit log",
        description:
            'Changes to the project, its missions, their metadata and the access to the project, newest first. Needs WRITE rights on the project. Page with `cursor`.',
    })
    @ApiOkResponse({
        description: 'One page of entries',
        type: SystemAuditLogDto,
    })
    async auditLog(
        @ParameterUuid('uuid') uuid: string,
        @Query() query: AuditLogPageQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<SystemAuditLogDto> {
        return this.auditLogService.listScoped(
            { projectUuid: uuid },
            query,
            auth.user,
            actionKeyOf(auth),
        );
    }

    @Get()
    @UserOrPersonalKey()
    @ApiOkResponse({
        description: 'Returns projects',
        type: ProjectsDto,
    })
    async getMany(
        @Query() query: ProjectQueryDto,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectsDto> {
        // Convert string 'true'/'false' to boolean
        const exactMatch = query.exactMatch === 'true';
        const starredOnly = query.starred === 'true';
        const publicOnly = query.public === 'true';

        return await this.projectService.findMany(
            query.projectUuids ?? [],
            query.projectPatterns ?? [],
            query.sortBy,
            query.sortOrder,
            query.skip,
            query.take,
            query.creatorUuid,
            user.user.uuid,
            exactMatch,
            starredOnly,
            publicOnly,
        );
    }

    @Post(':uuid/star')
    @UserOnly()
    @CanReadProject()
    @ApiOperation({
        summary: 'Star a project',
        description:
            'Marks the project as a favorite of the current user. Stars are ' +
            'private to the user and do not change who can access the ' +
            'project. Starring an already starred project succeeds without ' +
            'creating a second star.',
    })
    @ApiCreatedResponse({
        description: 'Returns the resulting star state',
        type: ProjectStarDto,
    })
    async starProject(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectStarDto> {
        return this.projectService.starProject(uuid, user.user.uuid);
    }

    @Delete(':uuid/star')
    @UserOnly()
    @CanReadProject()
    @ApiOperation({
        summary: 'Remove the star from a project',
        description:
            "Removes the current user's star from the project. Un-starring " +
            'a project that is not starred succeeds without doing anything.',
    })
    @ApiOkResponse({
        description: 'Returns the resulting star state',
        type: ProjectStarDto,
    })
    async unstarProject(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectStarDto> {
        return this.projectService.unstarProject(uuid, user.user.uuid);
    }

    @Get(':uuid/readme')
    @CanReadProject()
    @ApiOkResponse({
        description: 'Returns the README of the project',
        type: ProjectReadmeDto,
    })
    async getProjectReadme(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<ProjectReadmeDto> {
        return this.projectReadmeService.get(uuid);
    }

    @Put(':uuid/readme')
    @CanWriteProject()
    @ApiOkResponse({
        description: 'Returns the saved README',
        type: ProjectReadmeDto,
    })
    async updateProjectReadme(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: UpdateProjectReadmeDto,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectReadmeDto> {
        return this.projectReadmeService.update(uuid, dto, user.user);
    }

    @Delete(':uuid/readme')
    @CanWriteProject()
    @ApiOperation({
        summary: 'Delete the README of a project',
        description:
            'Deleting the README of a project that has none succeeds ' +
            'without doing anything.',
    })
    @ApiOkResponse({
        description: 'Returns the (now empty) README',
        type: ProjectReadmeDto,
    })
    async deleteProjectReadme(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectReadmeDto> {
        await this.projectReadmeService.remove(uuid, user.user);
        return this.projectReadmeService.get(uuid);
    }

    @ApiOperation({
        summary: 'Add User to Project',
        description: 'Adds a user to a project with the given rights.',
    })
    @ApiCreatedResponse({
        type: ProjectDto,
        description: 'The Project the user was added to.',
    })
    @Post(':uuid/users')
    @CanWriteProject()
    @NoApiKeys()
    @OutputDto(ProjectDto)
    async addUserToProject(
        @ParameterUuid('uuid', 'UUID of Project') uuid: string,
        @Body() body: AddUserToProjectDto,
        @AddUser() requestUser: AuthHeader,
    ): Promise<ProjectDto> {
        const projectEntity =
            await this.accessModificationService.addUserToProject(
                uuid,
                body.userUuid,
                body.rights,
                requestUser,
            );
        return projectEntityToDto(projectEntity);
    }

    @Get(':uuid/metadata-types')
    @CanReadProject()
    @ApiOperation({ summary: "List a project's metadata fields" })
    @ApiOkResponse({ type: MetadataTypeDto, isArray: true })
    async listMetadataTypes(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<MetadataTypeDto[]> {
        return this.metadataService.listProjectMetadataTypes(uuid);
    }

    @Post(':uuid/metadata-types')
    @CanWriteProject()
    @ApiOperation({
        summary: 'Create a metadata field in a project',
        description:
            'Names are unique per project, ignoring case: `Robot` and ' +
            '`robot` are the same field (409).',
    })
    @ApiCreatedResponse({ type: MetadataTypeDto })
    async createMetadataType(
        @ParameterUuid('uuid') uuid: string,
        @Body() body: CreateMetadataTypeDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataTypeDto> {
        return this.metadataService.createMetadataType(uuid, body, auth.user);
    }

    @Post(':uuid/metadata-types/copy')
    @CanWriteProject()
    @ApiOperation({
        summary: "Copy another project's metadata fields into this project",
        description:
            'Needs read access to the source project. Fields whose name ' +
            'already exists here are skipped.',
    })
    @ApiCreatedResponse({ type: MetadataTypeDto, isArray: true })
    async copyMetadataTypes(
        @ParameterUuid('uuid') uuid: string,
        @Body() body: CopyMetadataTypesDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataTypeDto[]> {
        const canRead = await this.projectGuardService.canAccessProject(
            auth.user,
            body.sourceProjectUUID,
        );
        if (!canRead) {
            throw new ForbiddenException(
                'You cannot read the project to copy from',
            );
        }
        return this.metadataService.copyMetadataTypes(
            uuid,
            body.sourceProjectUUID,
            auth.user,
        );
    }

    @Patch(':uuid/metadata-types/:typeUuid')
    @CanWriteProject()
    @ApiOperation({
        summary: 'Rename a metadata field or change it',
        description:
            'The type can only change while no mission has a value for the ' +
            'field (409 otherwise).',
    })
    @ApiOkResponse({ type: MetadataTypeDto })
    async updateMetadataType(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('typeUuid') typeUuid: string,
        @Body() body: UpdateMetadataTypeDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataTypeDto> {
        return this.metadataService.updateMetadataType(
            uuid,
            typeUuid,
            body,
            auth.user,
        );
    }

    @Delete(':uuid/metadata-types/:typeUuid')
    @CanWriteProject()
    @ApiOperation({
        summary: 'Delete a metadata field',
        description:
            'A field that missions use is only deleted with `force=true`, ' +
            'which deletes their values too (409 otherwise).',
    })
    @ApiOkResponse({ type: RemoveMetadataTypeDto })
    async removeMetadataType(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('typeUuid') typeUuid: string,
        @AddUser() auth: AuthHeader,
        @Query('force') force?: string,
    ): Promise<RemoveMetadataTypeDto> {
        await this.metadataService.deleteMetadataType(
            uuid,
            typeUuid,
            force === 'true',
            auth.user,
        );
        return {};
    }

    @Put(':uuid/metadata-types')
    @CanWriteProject()
    @ApiOperation({
        summary: "Set which of a project's metadata fields are required",
        description:
            'The given fields become required, all other fields of the ' +
            'project optional. At least one of `metadataTypeUUIDs` / ' +
            '`tagTypeUUIDs` must be given (`tagTypeUUIDs` is the deprecated ' +
            'alias); an explicit empty array makes every field optional. ' +
            "Uuids of other projects' fields are rejected with 400.",
    })
    @ApiOkResponse({
        description: 'Empty response',
        type: UpdateMetadataTypesDto,
    })
    async updateMetadataTypes(
        @ParameterUuid('uuid') uuid: string,
        @Body() body: UpdateMetadataTypesBodyDto,
        @AddUser() auth: AuthHeader,
    ): Promise<UpdateMetadataTypesDto> {
        const uuids = body.metadataTypeUUIDs ?? body.tagTypeUUIDs;

        // `UpdateMetadataTypesBodyDto` already enforces this, but defaulting
        // to [] here would silently make every field optional, so guard
        // explicitly instead.
        if (uuids === undefined) {
            throw new BadRequestException(
                'Either metadataTypeUUIDs or tagTypeUUIDs must be provided',
            );
        }

        await this.metadataService.setRequiredMetadataTypes(
            uuid,
            uuids,
            auth.user,
        );
        return {
            success: true,
        };
    }

    @Get(':uuid/access')
    @CanReadProject()
    @ApiOkResponse({
        description: 'Returns the project access',
        type: ProjectAccessListDto,
    })
    async getProjectAccess(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectAccessListDto> {
        return this.accessQueryService.getProjectAccesses(uuid, user.user);
    }

    @Post(':uuid/access')
    @CanWriteProject()
    @NoApiKeys()
    @ApiCreatedResponse({
        description: 'Returns the project access',
        type: ProjectAccessListDto,
    })
    async updateProjectAccess(
        @ParameterUuid('uuid') uuid: string,
        @Body(new ParseArrayPipe({ items: ProjectAccessDto }))
        body: ProjectAccessDto[],
        @AddUser() auth: AuthHeader,
    ): Promise<ProjectAccessListDto> {
        return this.accessModificationService.updateProjectAccess(
            uuid,
            body,
            auth,
        );
    }
}
