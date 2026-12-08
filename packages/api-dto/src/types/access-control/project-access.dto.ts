/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { Paginated } from '@api-dto/pagination';
import { AccessGroupRights, AccessGroupType } from '@kleinkram/shared';
import { IsSkip, IsTake, normalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform, Type } from 'class-transformer';
import {
    IsDate,
    IsEnum,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

@Expose()
export class ProjectAccessDto {
    @ApiProperty()
    // only the canonical (hyphenated) form: PostgreSQL also accepts other
    // spellings of the same uuid, which would get past string comparisons
    @IsUUID()
    @Expose()
    @Transform(({ value, obj }) =>
        normalizeUuid(obj.accessGroup?.uuid ?? value),
    )
    uuid!: string;

    @ApiProperty()
    @IsString()
    @Expose()
    @Transform(({ value, obj }) => obj.accessGroup?.name ?? value)
    name!: string;

    @ApiProperty({
        description: 'Type of the access group',
        format: 'AccessGroupType',
        enum: AccessGroupType,
    })
    @IsEnum(AccessGroupType)
    @Expose()
    @Transform(({ value, obj }) => obj.accessGroup?.type ?? value)
    type!: AccessGroupType;

    @ApiProperty()
    @IsNumber()
    @Expose()
    @Transform(
        ({ value, obj }) => obj.accessGroup?.memberships?.length ?? value,
    )
    memberCount!: number;

    @ApiProperty({
        description: 'Rights of the user in the access group',
        format: 'AccessGroupRights',
        enum: AccessGroupRights,
    })
    @IsEnum(AccessGroupRights)
    @Expose()
    rights!: AccessGroupRights;

    @ApiProperty({
        description:
            "When the group's access to the project ends. Null or missing: it does not end.",
        type: String,
        format: 'date-time',
        nullable: true,
        required: false,
    })
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    @Expose()
    expirationDate?: Date | null;

    @ApiProperty({
        description:
            "Profile picture of the user, for a user's own (primary) group. Null for other groups. Ignored when sent.",
        type: String,
        nullable: true,
        required: false,
    })
    @IsOptional()
    @IsString()
    @Expose()
    @Transform(({ value, obj }) =>
        obj.accessGroup === undefined
            ? value
            : obj.accessGroup.type === AccessGroupType.PRIMARY
              ? (obj.accessGroup.memberships?.[0]?.user?.avatarUrl ?? null)
              : null,
    )
    avatarUrl?: string | null;

    @ApiProperty({
        description:
            'Email address of the user of a primary group. In full if the requester has Delete rights on the project, shares an affiliation group with the user, or is an admin; otherwise masked, e.g. "d•••••@ethz.ch". Null for other groups. Ignored when sent.',
        type: String,
        nullable: true,
        required: false,
    })
    @IsOptional()
    @IsString()
    @Expose()
    email?: string | null;
}

export class ProjectAccessListDto implements Paginated<ProjectAccessDto> {
    @ApiProperty({
        type: () => [ProjectAccessDto],
        isArray: true,
    })
    @ValidateNested()
    @Type(() => ProjectAccessDto)
    data!: ProjectAccessDto[];

    @ApiProperty()
    @IsNumber()
    count!: number;

    @ApiProperty()
    @IsSkip()
    skip!: number;

    @ApiProperty()
    @IsTake()
    take!: number;
}
