import {
    ApiCreatedResponse,
    ApiOkResponse,
    ApiResponse,
    OutputDto,
} from '@/decorators';
import { AccessModificationService } from '@/services/access-modification.service';
import { AccessQueryService } from '@/services/access-query.service';
import {
    AccessCandidatesDto,
    AccessGroupAuditLogsDto,
    AccessGroupDto,
    AccessGroupsDto,
    AddAccessGroupToProjectsDto,
    AddUsersToAccessGroupDto,
    CreateAccessGroupDto,
    DeleteAccessGroupResponseDto,
    GetFilteredAccessGroupsDto,
    GroupMembershipDto,
    PaginatedQueryDto,
    ProjectDto,
    RemoveAccessGroupFromProjectResponseDto,
    RemoveUsersFromAccessGroupDto,
    SetAccessGroupUserExpirationDto,
    SetAccessGroupUserPermissionsDto,
} from '@kleinkram/api-dto';
import {
    Body,
    ConflictException,
    Controller,
    Delete,
    ForbiddenException,
    Get,
    NotFoundException,
    Post,
    Put,
    Query,
} from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { EntityNotFoundError } from 'typeorm';
import { ParameterUuid } from '../../validation/parameter-decorators';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    CanCreate,
    CanDeleteProject,
    CanEditGroup,
    NoApiKeys,
    UserOnly,
    fromParameter,
} from '../auth/roles.decorator';

@Controller('access-groups')
export class AccessController {
    constructor(
        private readonly accessQueryService: AccessQueryService,
        private readonly accessModificationService: AccessModificationService,
    ) {}

    @ApiOperation({
        summary: 'Get filtered AccessGroups',
        description:
            'Admins get every group that is not hidden. Everyone else gets affiliation groups, the groups they are an active member of, and the groups with access to a project they have Delete rights on. Member lists are only included for groups the requester is a member of; `memberCount` is always set. Grants on projects the requester cannot open are left out for groups they are not a member of.',
    })
    @ApiOkResponse({
        description: 'Returns the AccessGroups',
        type: AccessGroupsDto,
    })
    @Get()
    @CanCreate()
    @UserOnly()
    async search(
        @Query() query: GetFilteredAccessGroupsDto,
        @AddUser() user: AuthHeader,
    ): Promise<AccessGroupsDto> {
        return this.accessQueryService.searchAccessGroup(
            user.user,
            query.search,
            query.type,
            query.skip,
            query.take,
        );
    }

    // declared before `:uuid`, which would otherwise match "candidates"
    @Get('candidates')
    @UserOnly()
    @ApiOperation({
        summary: 'Search users and groups to give access to a project',
        description:
            'Available to all users, including external users. Admins find all groups and users by name. Everyone else finds affiliation groups, their own groups, groups with access to projects they have Delete rights on, and by name the users they share a custom or affiliation group with or who are granted directly on a project they are on; other users only by their full email address. Lookups by full email address are limited per user; past the limit the endpoint answers 429.',
    })
    @ApiOkResponse({
        description: 'The matching users (as primary groups) and groups',
        type: AccessCandidatesDto,
    })
    async searchCandidates(
        @Query() query: PaginatedQueryDto,
        @AddUser() user: AuthHeader,
    ): Promise<AccessCandidatesDto> {
        return this.accessQueryService.searchAccessCandidates(
            user.user,
            query.search ?? '',
            query.skip,
            query.take,
        );
    }

    @Get(':uuid')
    @UserOnly()
    @ApiOkResponse({
        type: AccessGroupDto,
        description: 'Returns the AccessGroup',
    })
    @ApiResponse({
        status: 404,
        type: NotFoundException,
        description: 'Access Group not found',
    })
    @ApiOperation({
        summary: 'Get AccessGroup by UUID',
        description:
            'Joins: memberships, memberships.user, project_access, project_access.project,  project_access.project.creator',
    })
    async getAccessGroup(
        @ParameterUuid('uuid', 'AccessGroup UUID') uuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<AccessGroupDto> {
        return await this.accessQueryService
            .getAccessGroup(uuid, user.user.uuid)
            .catch((error: unknown) => {
                if (error instanceof EntityNotFoundError) {
                    throw new NotFoundException('AccessGroup not found');
                }
                throw error;
            });
    }

    @Get(':uuid/audit-logs')
    @CanEditGroup()
    @ApiOkResponse({
        type: AccessGroupAuditLogsDto,
        description: 'Returns the audit logs for the Access Group',
    })
    @ApiOperation({
        summary: 'Get audit logs for an AccessGroup',
        description:
            'Returns chronologically sorted list of audit events for the specified group.',
    })
    async getAuditLogs(
        @ParameterUuid('uuid', 'AccessGroup UUID') uuid: string,
    ): Promise<AccessGroupAuditLogsDto> {
        return this.accessQueryService.getAuditLogs(uuid);
    }

    @Post()
    @CanCreate()
    @ApiCreatedResponse({
        type: AccessGroupDto,
        description: 'Returns the created AccessGroup',
    })
    @ApiOperation({
        summary: 'Create AccessGroup',
        description:
            'Creates a new AccessGroup with the given name and the user as creator',
    })
    async createAccessGroup(
        @Body() body: CreateAccessGroupDto,
        @AddUser() user: AuthHeader,
    ): Promise<AccessGroupDto> {
        const accessGroup =
            await this.accessModificationService.createAccessGroup(
                body.name,
                user,
            );
        return this.accessQueryService.getAccessGroup(
            accessGroup.uuid,
            user.user.uuid,
        );
    }

    @ApiOperation({
        summary: 'Add Users to Access Group',
        description:
            'Adds one or more users in a single transaction: either all of them are added or none.',
    })
    @ApiCreatedResponse({
        type: AccessGroupDto,
        description: 'The Access Group the users were added to.',
    })
    @ApiResponse({
        status: 404,
        type: NotFoundException,
        description:
            'The Access Group or one of the users was not found. No user was added.',
    })
    @ApiResponse({
        status: 409,
        type: ConflictException,
        description: 'One of the users is already a member. No user was added.',
    })
    @Post(':uuid/users')
    @CanEditGroup()
    async addUsersToAccessGroup(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @Body() body: AddUsersToAccessGroupDto,
        @AddUser() requestUser: AuthHeader,
    ): Promise<AccessGroupDto> {
        await this.accessModificationService
            .addUsersToAccessGroup(
                uuid,
                body.userUuids,
                body.canEditGroup,
                body.expireDate,
                requestUser,
            )
            .catch((error: unknown) => {
                if (error instanceof EntityNotFoundError) {
                    throw new NotFoundException('AccessGroup not found');
                }
                throw error;
            });
        return this.accessQueryService.getAccessGroup(
            uuid,
            requestUser.user.uuid,
        );
    }

    @ApiOperation({
        summary: 'Remove User from Access Group',
    })
    @ApiResponse({
        status: 200,
        type: AccessGroupDto,
        description: 'The Access Group the user was removed from.',
    })
    @Delete(':uuid/users/:userUuid')
    @CanEditGroup()
    @OutputDto(AccessGroupDto)
    async removeUserFromAccessGroup(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @ParameterUuid('userUuid', 'UUID of User to remove') userUuid: string,
        @AddUser() requestUser: AuthHeader,
    ): Promise<AccessGroupDto> {
        await this.accessModificationService.removeUsersFromAccessGroup(
            uuid,
            [userUuid],
            requestUser,
        );
        return this.accessQueryService.getAccessGroup(
            uuid,
            requestUser.user.uuid,
            { leftGroup: [userUuid].includes(requestUser.user.uuid) },
        );
    }

    @ApiOperation({
        summary: 'Bulk Remove Users from Access Group',
    })
    @ApiResponse({
        status: 200,
        type: AccessGroupDto,
        description: 'The Access Group the users were removed from.',
    })
    @Delete(':uuid/users')
    @CanEditGroup()
    @OutputDto(AccessGroupDto)
    async removeUsersFromAccessGroup(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @Body() body: RemoveUsersFromAccessGroupDto,
        @AddUser() requestUser: AuthHeader,
    ): Promise<AccessGroupDto> {
        await this.accessModificationService.removeUsersFromAccessGroup(
            uuid,
            body.userUuids,
            requestUser,
        );
        return this.accessQueryService.getAccessGroup(
            uuid,
            requestUser.user.uuid,
            { leftGroup: body.userUuids.includes(requestUser.user.uuid) },
        );
    }

    @ApiOperation({
        summary: 'Add Access Group to Projects',
        description:
            'Adds an Access Group to one or more Projects with the given rights, in a single transaction: either it is added to all of them or to none. The caller needs Modify rights on every listed Project.',
    })
    @ApiCreatedResponse({
        description: 'Returns the Projects, in the order of the request',
        type: [ProjectDto],
    })
    @ApiResponse({
        status: 403,
        type: ForbiddenException,
        description:
            'The user does not have Modify permissions on every listed project. The Access Group was added to none.',
    })
    @Post(':uuid/projects')
    // The projects are a list in the body, which `@CanWriteProject()` cannot
    // read: the service checks WRITE rights on each of them instead.
    @UserOnly()
    async addAccessGroupToProjects(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @Body() body: AddAccessGroupToProjectsDto,
        @AddUser() user: AuthHeader,
    ): Promise<ProjectDto[]> {
        return this.accessModificationService.addAccessGroupToProjects(
            uuid,
            body.projects,
            user,
        );
    }

    @Delete(':uuid/projects/:projectUuid')
    @CanDeleteProject(fromParameter('projectUuid'))
    @NoApiKeys()
    @ApiResponse({
        status: 200,
        type: RemoveAccessGroupFromProjectResponseDto,
        description: 'The Access Group was removed from the Project.',
    })
    @OutputDto(RemoveAccessGroupFromProjectResponseDto)
    async removeAccessGroupFromProject(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @ParameterUuid('projectUuid', 'UUID of Project') projectUuid: string,
        @AddUser() user: AuthHeader,
    ): Promise<RemoveAccessGroupFromProjectResponseDto> {
        await this.accessModificationService.removeAccessGroupFromProject(
            projectUuid,
            uuid,
            user,
        );
        return { success: true };
    }

    @Delete(':uuid')
    @CanEditGroup()
    @ApiResponse({
        status: 200,
        type: DeleteAccessGroupResponseDto,
        description: 'The Access Group was deleted.',
    })
    @OutputDto(DeleteAccessGroupResponseDto)
    async deleteAccessGroup(
        @ParameterUuid('uuid', 'UUID of AccessGroup to be deleted')
        uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<DeleteAccessGroupResponseDto> {
        await this.accessModificationService.deleteAccessGroup(uuid, auth);
        return { success: true };
    }

    @Put(':uuid/users/:userUuid/expiration')
    @CanEditGroup()
    @ApiOkResponse({
        description: 'Returns the updated GroupMembership',
        type: GroupMembershipDto,
    })
    @ApiOperation({
        summary: 'Set expiration date for user in AccessGroup',
        description: 'Sets the expiration date for the user in the AccessGroup',
    })
    async setExpireDate(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @ParameterUuid('userUuid', 'UUID of User to set expiration')
        userUuid: string,
        @Body() body: SetAccessGroupUserExpirationDto,
        @AddUser() requestUser: AuthHeader,
    ): Promise<GroupMembershipDto> {
        return this.accessModificationService.setExpireDate(
            uuid,
            userUuid,
            body.expireDate,
            requestUser,
        );
    }

    @Put(':uuid/users/:userUuid/permissions')
    @CanEditGroup()
    @ApiOkResponse({
        description: 'Returns the updated GroupMembership',
        type: GroupMembershipDto,
    })
    @ApiOperation({
        summary: 'Set permissions for user in AccessGroup',
        description: 'Promotes or demotes a user as group editor',
    })
    async setPermissions(
        @ParameterUuid('uuid', 'UUID of AccessGroup') uuid: string,
        @ParameterUuid('userUuid', 'UUID of User') userUuid: string,
        @Body() body: SetAccessGroupUserPermissionsDto,
        @AddUser() requestUser: AuthHeader,
    ): Promise<GroupMembershipDto> {
        return this.accessModificationService.setCanEditGroup(
            uuid,
            userUuid,
            body.canEditGroup,
            requestUser,
        );
    }
}
