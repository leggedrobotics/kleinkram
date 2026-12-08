import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsDate,
    IsEnum,
    IsIn,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export const MY_ACCESS_SCOPES = ['project', 'mission'] as const;
export type MyAccessScope = (typeof MY_ACCESS_SCOPES)[number];

/** One grant that gives the current user rights on a project or mission. */
export class MyAccessSourceDto {
    @ApiProperty({
        description: 'Rights this grant gives.',
        format: 'AccessGroupRights',
        enum: AccessGroupRights,
    })
    @IsEnum(AccessGroupRights)
    rights!: AccessGroupRights;

    @ApiProperty({
        description:
            'Where the grant is set: on the project, or on the mission itself.',
        enum: MY_ACCESS_SCOPES,
    })
    @IsIn(MY_ACCESS_SCOPES)
    scope!: MyAccessScope;

    @ApiProperty({ description: 'The access group that holds the grant.' })
    @IsUUID()
    accessGroupUuid!: string;

    @ApiProperty({
        description:
            'Name of the access group. For a primary group, the name of its user.',
    })
    @IsString()
    accessGroupName!: string;

    @ApiProperty({
        description:
            'Type of the access group. `PUBLIC` means the project is public.',
        format: 'AccessGroupType',
        enum: AccessGroupType,
    })
    @IsEnum(AccessGroupType)
    accessGroupType!: AccessGroupType;

    @ApiProperty({
        description:
            'When this grant stops giving the user rights: the earlier of the end of the grant and the end of the group membership. Null: it does not end.',
        type: String,
        format: 'date-time',
        nullable: true,
    })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    expiresAt!: Date | null;
}

/** The current user's own rights on a project or mission, and where they come from. */
export class MyAccessDto {
    @ApiProperty({
        description:
            'Effective rights: the highest rights of all sources, or `_ADMIN` (100) for system admins.',
        format: 'AccessGroupRights',
        enum: AccessGroupRights,
    })
    @IsEnum(AccessGroupRights)
    rights!: AccessGroupRights;

    @ApiProperty({
        description:
            'Whether the user is a system admin, who has every right without a grant.',
    })
    @IsBoolean()
    isAdmin!: boolean;

    @ApiProperty({
        description:
            'Every active grant that gives the user rights, highest rights first. A mission lists the grants on its project as well.',
        type: () => [MyAccessSourceDto],
    })
    @ValidateNested({ each: true })
    @Type(() => MyAccessSourceDto)
    sources!: MyAccessSourceDto[];
}
