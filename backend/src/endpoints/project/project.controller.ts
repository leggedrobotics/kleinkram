import {
    ApiCreatedResponse,
    ApiOkResponse,
    ApiResponse,
    OutputDto,
} from '@/decorators';
import { projectEntityToDto } from '@/serialization';
import { AccessModificationService } from '@/services/access-modification.service';
import { AccessQueryService } from '@/services/access-query.service';
import { ProjectReadmeService } from '@/services/project-readme.service';
import { ProjectService } from '@/services/project.service';
import { ParameterUuid as ParameterUID } from '@/validation/parameter-decorators';
import { QueryTake } from '@/validation/query-decorators';
import {
    AddMetadataTypeDto,
    AddMetadataTypeQueryDto,
    AddUserToProjectDto,
    CreateProject,
    DefaultRights,
    DeleteProjectResponseDto,
    ProjectAccessDto,
    ProjectAccessListDto,
    ProjectDto,
    ProjectQueryDto,
    ProjectReadmeDto,
    ProjectsDto,
    ProjectStarDto,
    ProjectWithRequiredMetadataTypesDto,
    RemoveMetadataTypeDto,
    ResentProjectsDto,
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
    Get,
    ParseArrayPipe,
    Post,
    Put,
    Query,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    CanCreate,
    CanDeleteProject,
    CanReadProject,
    CanWriteProject,
    LoggedIn,
    UserOnly,
} from '../auth/roles.decorator';

@Controller(['projects'])
export class ProjectController {
    constructor(
        private readonly projectService: ProjectService,
        private readonly projectReadmeService: ProjectReadmeService,
        private readonly accessQueryService: AccessQueryService,
        private readonly accessModificationService: AccessModificationService,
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
        type: ResentProjectsDto,
    })
    async getRecentProjects(
        @QueryTake('take') take: number,
        @AddUser() user: AuthHeader,
    ): Promise<ResentProjectsDto> {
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
        @ParameterUID('uuid') uuid: string,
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
        @ParameterUID('uuid') uuid: string,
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
    async deleteProject(@ParameterUID('uuid') uuid: string): Promise<void> {
        return this.projectService.deleteProject(uuid);
    }

    @Get()
    @UserOnly()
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
        @ParameterUID('uuid') uuid: string,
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
        @ParameterUID('uuid') uuid: string,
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
        @ParameterUID('uuid') uuid: string,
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
        @ParameterUID('uuid') uuid: string,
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
        @ParameterUID('uuid') uuid: string,
    ): Promise<ProjectReadmeDto> {
        await this.projectReadmeService.remove(uuid);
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
    @OutputDto(ProjectDto)
    async addUserToProject(
        @ParameterUID('uuid', 'UUID of Project') uuid: string,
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

    @Post(':uuid/metadata-types')
    @CanWriteProject()
    @ApiOperation({
        summary: 'Add a required metadata type to a project',
        description:
            'At least one of the `metadataTypeUUID` / `tagTypeUUID` query ' +
            'parameters must be given (`tagTypeUUID` is the deprecated ' +
            'alias; if both are given, `metadataTypeUUID` wins). Requests ' +
            'providing neither are rejected with 400.',
    })
    @ApiCreatedResponse({
        description: 'Empty response',
        type: AddMetadataTypeDto,
    })
    async addMetadataType(
        @ParameterUID('uuid') uuid: string,
        @Query() query: AddMetadataTypeQueryDto,
    ): Promise<AddMetadataTypeDto> {
        const typeUuid = query.metadataTypeUUID ?? query.tagTypeUUID;

        // `AddMetadataTypeQueryDto` already enforces this, but defaulting to a
        // bogus uuid here would turn a client mistake into a 500, so guard
        // explicitly instead of falling back to ''.
        if (typeUuid === undefined) {
            throw new BadRequestException(
                'Either metadataTypeUUID or tagTypeUUID must be provided',
            );
        }

        await this.projectService.addMetadataType(uuid, typeUuid);
        return {};
    }

    @Delete(':uuid/metadata-types/:typeUuid')
    @CanWriteProject()
    @ApiOkResponse({
        type: RemoveMetadataTypeDto,
        description: 'Empty response',
    })
    async removeMetadataType(
        @ParameterUID('uuid') uuid: string,
        @ParameterUID('typeUuid') typeUuid: string,
    ): Promise<RemoveMetadataTypeDto> {
        await this.projectService.removeMetadataType(uuid, typeUuid);
        return {};
    }

    @Put(':uuid/metadata-types')
    @CanWriteProject()
    @ApiOperation({
        summary: "Replace a project's required metadata types",
        description:
            'Replaces the full set of required metadata types. At least one ' +
            'of `metadataTypeUUIDs` / `tagTypeUUIDs` must be given in the ' +
            'body (`tagTypeUUIDs` is the deprecated alias; if both are ' +
            'given, `metadataTypeUUIDs` wins); a body providing ' +
            'neither — `{}`, or one that only carries a misspelled key — is ' +
            'rejected with 400 rather than clearing the project. Passing an ' +
            'explicit empty array clears the required metadata types.',
    })
    @ApiOkResponse({
        description: 'Empty response',
        type: UpdateMetadataTypesDto,
    })
    async updateMetadataTypes(
        @ParameterUID('uuid') uuid: string,
        @Body() body: UpdateMetadataTypesBodyDto,
    ): Promise<UpdateMetadataTypesDto> {
        const uuids = body.metadataTypeUUIDs ?? body.tagTypeUUIDs;

        // `UpdateMetadataTypesBodyDto` already enforces this, but defaulting
        // to [] here would silently wipe the project's required metadata
        // types, so guard explicitly instead.
        if (uuids === undefined) {
            throw new BadRequestException(
                'Either metadataTypeUUIDs or tagTypeUUIDs must be provided',
            );
        }

        await this.projectService.updateMetadataTypes(uuid, uuids);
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
        @ParameterUID('uuid') uuid: string,
    ): Promise<ProjectAccessListDto> {
        return this.accessQueryService.getProjectAccesses(uuid);
    }

    @Post(':uuid/access')
    @CanWriteProject()
    @ApiCreatedResponse({
        description: 'Returns the project access',
        type: ProjectAccessListDto,
    })
    async updateProjectAccess(
        @ParameterUID('uuid') uuid: string,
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
