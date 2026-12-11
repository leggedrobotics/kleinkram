import { ApiCreatedResponse, ApiOkResponse } from '@/decorators';
import { categoryEntityToDto } from '@/serialization';
import { CategoryService } from '@/services/category.service';
import { ParameterUuid } from '@/validation/parameter-decorators';
import { QueryOptionalString, QueryUUID } from '@/validation/query-decorators';
import {
    CategoriesDto,
    CategoryDto,
    SuccessResponseDto,
} from '@kleinkram/api-dto';
import {
    BodyOptionalString,
    BodyString,
    BodyUUID,
    BodyUUIDArray,
} from '@kleinkram/validation';
import { Controller, Get, Post, Put } from '@nestjs/common';
import { AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    CanCreateInProjectByBody,
    CanReadProject,
    CanWriteMissionByBody,
    CanWriteProject,
    fromBody,
    fromQuery,
} from '../auth/roles.decorator';

@Controller('categories')
export class CategoryController {
    constructor(private readonly categoryService: CategoryService) {}

    @Get()
    @CanReadProject(fromQuery('projectUuid'))
    @ApiOkResponse({
        description: 'Get all categories in a project',
        type: CategoriesDto,
    })
    async getAll(
        @QueryUUID('projectUuid', 'Project UUID') projectUuid: string,
        @QueryOptionalString('filter', 'Filter by Category name')
        filter?: string,
    ): Promise<CategoriesDto> {
        return this.categoryService.getAll(projectUuid, filter);
    }

    @Post()
    @CanCreateInProjectByBody()
    @ApiCreatedResponse({
        description: 'Returns the created category',
        type: CategoryDto,
    })
    async createCategory(
        @BodyString('name', 'Category Name') name: string,
        @AddUser() user: AuthHeader,
        @BodyUUID('projectUUID', 'Project UUID') projectUUID: string,
        @BodyOptionalString('description', 'Category Description')
        description?: string,
    ): Promise<CategoryDto> {
        const category = await this.categoryService.create(
            name,
            projectUUID,
            user,
            description ?? '',
        );
        return categoryEntityToDto(category);
    }

    @Put(':uuid')
    @CanWriteProject(fromBody('projectUUID'))
    @ApiOkResponse({
        description: 'Returns the updated category',
        type: CategoryDto,
    })
    async updateCategoryDescription(
        @ParameterUuid('uuid', 'Category UUID') uuid: string,
        @BodyUUID('projectUUID', 'Project UUID') projectUUID: string,
        @BodyString('description', 'Category Description') description: string,
        @AddUser() user: AuthHeader,
    ): Promise<CategoryDto> {
        const category = await this.categoryService.updateDescription(
            uuid,
            projectUUID,
            description,
            user.user,
        );
        return categoryEntityToDto(category);
    }

    // this should be moved to the file controller
    @Post('add-many')
    @CanWriteMissionByBody()
    @ApiCreatedResponse({
        description: 'Categories added successfully',
        type: SuccessResponseDto,
    })
    async addManyCategories(
        @BodyUUID('missionUUID', 'Mission UUID') missionUUID: string,
        @BodyUUIDArray('files', 'List of File UUID where Categries are added')
        files: string[],
        @BodyUUIDArray('categories', 'List of Category UUID to be added')
        categories: string[],
    ) {
        return this.categoryService.addManyCategories(
            missionUUID,
            files,
            categories,
        );
    }
}
