import { ApiOkResponse } from '@/decorators';
import { MetadataService } from '@/services/metadata.service';
import {
    FilteredMetadataTypesQueryDto,
    MetadataFieldsDto,
    MetadataFieldsQueryDto,
    MetadataTypesDto,
    PaginatedQueryDto,
} from '@kleinkram/api-dto';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import { LoggedIn } from '../auth/roles.decorator';

/**
 * Read-only view over the metadata fields of all projects the user can read.
 * Fields are created and changed per project, under
 * `/projects/:uuid/metadata-types`.
 */
@Controller('metadata-types')
export class MetadataTypeController {
    constructor(private readonly metadataService: MetadataService) {}

    @Get()
    @LoggedIn()
    @ApiOperation({
        summary: 'Metadata fields of the projects you can read',
        description:
            'Every project owns its fields, so a name appears once per ' +
            'project that has it. Each entry carries its `projectUuid`.',
    })
    @ApiOkResponse({
        description: 'Returns the metadata types',
        type: MetadataTypesDto,
    })
    async getAll(
        @Query() query: PaginatedQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataTypesDto> {
        return this.metadataService.getFiltered(
            auth.user.uuid,
            {},
            query.skip,
            query.take,
        );
    }

    @Get('filtered')
    @LoggedIn()
    @ApiOperation({
        summary: 'Search metadata fields by name, type or project',
    })
    @ApiOkResponse({
        description: 'Returns the matching metadata types',
        type: MetadataTypesDto,
    })
    async getFiltered(
        @Query() query: FilteredMetadataTypesQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataTypesDto> {
        return this.metadataService.getFiltered(
            auth.user.uuid,
            {
                name: query.name,
                type: query.type,
                projectUuid: query.projectUuid,
            },
            query.skip,
            query.take,
        );
    }

    @Get('fields')
    @LoggedIn()
    @ApiOperation({
        summary: 'Field names for search, across projects',
        description:
            'One entry per field name (ignoring case) over the projects you ' +
            'can read, or the given `projectUuids`. A name whose projects ' +
            'use different datatypes lists all of them. Filtering files by ' +
            'such a name compares each project in its own datatype.',
    })
    @ApiOkResponse({ type: MetadataFieldsDto })
    async getFields(
        @Query() query: MetadataFieldsQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MetadataFieldsDto> {
        return this.metadataService.getFields(
            auth.user.uuid,
            query.projectUuids,
        );
    }
}
