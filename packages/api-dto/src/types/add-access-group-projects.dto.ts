import {
    AccessGroupRights,
    GRANTABLE_ACCESS_GROUP_RIGHTS,
    MAX_ACCESS_GROUP_BATCH_SIZE,
} from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayNotEmpty,
    ArrayUnique,
    IsArray,
    IsDate,
    IsIn,
    IsOptional,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export class AccessGroupProjectRightsDto {
    @IsUUID()
    @ApiProperty({ description: 'Project UUID', format: 'uuid' })
    @NormalizeUuid()
    projectUuid!: string;

    @IsIn(GRANTABLE_ACCESS_GROUP_RIGHTS)
    @ApiProperty({
        description: 'Access Group Rights',
        format: 'AccessGroupRights',
        enum: GRANTABLE_ACCESS_GROUP_RIGHTS,
    })
    rights!: AccessGroupRights;

    @ApiProperty({
        description:
            "When the group's access to the project ends; must be in the future. Null or missing: it does not end. Applies only where the rights are added or raised: an entry that already gives the same or higher rights keeps its end date.",
        type: String,
        format: 'date-time',
        nullable: true,
        required: false,
    })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    expirationDate?: Date | null;
}

export class AddAccessGroupToProjectsDto {
    @IsArray()
    @ArrayNotEmpty()
    @ArrayMaxSize(MAX_ACCESS_GROUP_BATCH_SIZE)
    @ArrayUnique((entry: unknown) => {
        const projectUuid = (entry as { projectUuid?: unknown } | null)
            ?.projectUuid;
        return typeof projectUuid === 'string'
            ? projectUuid.toLowerCase()
            : entry;
    })
    @ValidateNested({ each: true })
    @Type(() => AccessGroupProjectRightsDto)
    @ApiProperty({
        description:
            'The projects to add the access group to, each with the rights it gets. Either all of them are added or none.',
        type: () => [AccessGroupProjectRightsDto],
        minItems: 1,
        maxItems: MAX_ACCESS_GROUP_BATCH_SIZE,
    })
    projects!: AccessGroupProjectRightsDto[];
}
