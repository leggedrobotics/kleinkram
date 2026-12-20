import { UserDto } from '@api-dto/user/user.dto';
import { OwnershipTransferKind } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    Min,
    ValidateIf,
    ValidateNested,
} from 'class-validator';

/** Something the user owns that acts or grants access on its own. */
export class OffboardingItemDto {
    @ApiProperty({
        enum: OwnershipTransferKind,
        enumName: 'OwnershipTransferKind',
    })
    @IsEnum(OwnershipTransferKind)
    kind!: OwnershipTransferKind;

    @ApiProperty({
        description:
            'The trigger, the latest version of the template, the access group or the project',
    })
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty({
        description:
            'Where it lives: the project and mission of a trigger, the version count of a template, the member count of a group, the mission count of a project',
    })
    @IsString()
    detail!: string;

    @ApiProperty({
        description:
            'The trigger type, for example `WEBHOOK`; empty for everything else',
    })
    @IsString()
    type!: string;
}

/** What disabling a user would end and what it would leave without an owner. */
export class UserOffboardingDto {
    @ApiProperty({ type: UserDto })
    @ValidateNested()
    @Type(() => UserDto)
    user!: UserDto;

    @ApiProperty({ description: 'Active web and CLI sessions' })
    @IsInt()
    @Min(0)
    sessionCount!: number;

    @ApiProperty({ description: 'Personal API keys that still work' })
    @IsInt()
    @Min(0)
    apiKeyCount!: number;

    @ApiProperty({
        description: 'Download links that are neither revoked nor expired',
    })
    @IsInt()
    @Min(0)
    downloadLinkCount!: number;

    @ApiProperty({
        description: 'Actions of the user that are queued or running',
    })
    @IsInt()
    @Min(0)
    activeActionCount!: number;

    @ApiProperty({
        description:
            'Groups the user is a member of, the personal group not counted',
    })
    @IsInt()
    @Min(0)
    membershipCount!: number;

    @ApiProperty({ description: 'Files the user uploaded; they stay' })
    @IsInt()
    @Min(0)
    fileCount!: number;

    @ApiProperty({
        type: [OffboardingItemDto],
        description:
            'What disabling would leave without anyone to run or manage it: triggers, action templates of the personal group, access groups the user alone can edit, projects only the personal group can delete',
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => OffboardingItemDto)
    items!: OffboardingItemDto[];
}

export class OwnershipTransferDto {
    @ApiProperty({
        enum: OwnershipTransferKind,
        enumName: 'OwnershipTransferKind',
    })
    @IsEnum(OwnershipTransferKind)
    kind!: OwnershipTransferKind;

    @ApiProperty({
        description: 'The item, as listed by `GET users/:uuid/offboarding`',
    })
    @IsUUID()
    uuid!: string;

    @ApiProperty({
        nullable: true,
        type: String,
        description:
            'The active user who takes the item over. `null` leaves it as it is: a trigger then stops running, and only admins can manage a group or project.',
    })
    @ValidateIf((_, value) => value !== null)
    @IsUUID()
    toUserUuid!: string | null;
}

/** Body of `POST /users/:uuid/disable`. */
export class DisableUserDto {
    @ApiProperty({
        description:
            'The email of the user, typed by the admin to confirm; the request fails if it does not match',
    })
    @IsString()
    email!: string;

    @ApiProperty({
        required: false,
        description: 'Why the user is disabled; shown in the audit log',
    })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    reason?: string;

    @ApiProperty({ type: [OwnershipTransferDto], required: false })
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => OwnershipTransferDto)
    transfers?: OwnershipTransferDto[];
}

export class UserDisabledDto {
    @ApiProperty({ example: true, type: Boolean })
    @IsBoolean()
    success!: boolean;

    @ApiProperty({ description: 'How many sessions ended' })
    @IsInt()
    @Min(0)
    sessionCount!: number;

    @ApiProperty({ description: 'How many personal API keys were revoked' })
    @IsInt()
    @Min(0)
    apiKeyCount!: number;

    @ApiProperty({ description: 'How many download links were revoked' })
    @IsInt()
    @Min(0)
    downloadLinkCount!: number;

    @ApiProperty({
        description: 'How many queued or running actions were canceled',
    })
    @IsInt()
    @Min(0)
    canceledActionCount!: number;

    @ApiProperty({ description: 'How many items moved to another user' })
    @IsInt()
    @Min(0)
    transferredCount!: number;
}
