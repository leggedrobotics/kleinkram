import { ProjectDto } from '@api-dto/project/base-project.dto';
import { AccessGroupRights } from '@kleinkram/shared';
import { Expose } from 'class-transformer';
import { IsEnum, IsOptional } from 'class-validator';

import { ApiProperty } from '@nestjs/swagger';

@Expose()
export class ProjectWithAccessRightsDto extends ProjectDto {
    @ApiProperty({
        description: 'Access Group Rights',
        format: 'AccessGroupRights',
        enum: AccessGroupRights,
    })
    @IsEnum(AccessGroupRights)
    @Expose()
    rights!: AccessGroupRights;

    @ApiProperty({
        description:
            "When the group's access to the project ends. Null: it does not end.",
        type: String,
        format: 'date-time',
        nullable: true,
        required: false,
    })
    @IsOptional()
    @Expose()
    expirationDate?: Date | null;
}
