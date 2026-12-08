/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { GroupMembershipDto } from '@api-dto/access-control/group-membership.dto';
import { ProjectWithAccessRightsDto } from '@api-dto/project/project-access.dto';
import { UserDto } from '@api-dto/user/user.dto';
import { AccessGroupType } from '@kleinkram/shared';
import { IsNotUndefined } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform, Type, plainToInstance } from 'class-transformer';
import {
    IsBoolean,
    IsDate,
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    Min,
    ValidateNested,
} from 'class-validator';

@Expose()
export class AccessGroupDto {
    @ApiProperty()
    @IsUUID()
    @Expose()
    uuid!: string;

    @ApiProperty()
    @IsString()
    @Expose()
    name!: string;

    @ApiProperty()
    @IsDate()
    @Expose()
    createdAt!: Date;

    @ApiProperty()
    @IsDate()
    @Expose()
    updatedAt!: Date;

    @ApiProperty()
    @IsEnum(AccessGroupType)
    @Expose()
    type!: AccessGroupType;

    @ApiProperty()
    @IsBoolean()
    @Expose()
    hidden!: boolean;

    @ApiProperty()
    @IsNotUndefined()
    @IsOptional()
    @ValidateNested()
    @Type(() => UserDto)
    @Expose()
    @Transform(({ value }) => value ?? null)
    creator!: UserDto | null;

    @ApiProperty({
        type: () => [GroupMembershipDto],
        description:
            'The members, for admins and members of the group. Empty for everyone else; see `memberCount`.',
    })
    @ValidateNested({ each: true })
    @Type(() => GroupMembershipDto)
    @Expose()
    @Transform(({ value }) => value ?? [])
    memberships!: GroupMembershipDto[];

    @ApiProperty({
        description: 'Number of active members of the group.',
    })
    @IsInt()
    @Min(0)
    @Expose()
    @Transform(({ value, obj }) => value ?? obj.memberships?.length ?? 0)
    memberCount!: number;

    @ApiProperty()
    @ValidateNested({ each: true })
    @Type(() => ProjectWithAccessRightsDto)
    @Expose()
    @Transform(({ value, obj }) => {
        const accesses = (obj.projectAccesses ??
            obj.project_accesses ??
            value ??
            []) as object[];
        return accesses.map((access) =>
            plainToInstance(ProjectWithAccessRightsDto, access, {
                excludeExtraneousValues: true,
            }),
        );
    })
    projectAccesses!: ProjectWithAccessRightsDto[];

    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    @Expose()
    emailPattern?: string;
}
