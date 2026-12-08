import { AccessGroupType } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsEnum,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    Min,
    ValidateNested,
} from 'class-validator';

/** A user or group that can be given access to a project. */
export class AccessCandidateDto {
    @ApiProperty({
        description:
            'UUID of the access group. A user is given access through their primary group.',
    })
    @IsUUID()
    uuid!: string;

    @ApiProperty({
        description: 'Name of the group. For a primary group, its user.',
    })
    @IsString()
    name!: string;

    @ApiProperty({
        description: '`PRIMARY` for a single user, otherwise a group.',
        format: 'AccessGroupType',
        enum: AccessGroupType,
    })
    @IsEnum(AccessGroupType)
    type!: AccessGroupType;

    @ApiProperty({ description: 'Number of active members of the group.' })
    @IsInt()
    @Min(0)
    memberCount!: number;

    @ApiProperty({
        description: 'Avatar of the user of a primary group.',
        nullable: true,
        type: String,
    })
    @IsOptional()
    @IsString()
    avatarUrl!: string | null;

    @ApiProperty({
        description:
            'For a primary group, the email address of its user if the requester may see it (exact match, a shared affiliation group, or a user whose access the requester manages), otherwise a masked form such as "d•••••@ethz.ch". Null for other groups.',
        nullable: true,
        type: String,
    })
    @IsOptional()
    @IsString()
    emailHint!: string | null;
}

export class AccessCandidatesDto {
    @ApiProperty({
        type: () => [AccessCandidateDto],
        description:
            'Matching users and groups. An exact email match comes first.',
    })
    @ValidateNested({ each: true })
    @Type(() => AccessCandidateDto)
    data!: AccessCandidateDto[];

    @ApiProperty({
        description: 'Number of matches, including those not in `data`.',
    })
    @IsNumber()
    count!: number;
}
