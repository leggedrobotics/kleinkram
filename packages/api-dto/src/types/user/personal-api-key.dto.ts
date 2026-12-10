import { Paginated } from '@api-dto/pagination';
import {
    AccessGroupRights,
    API_KEY_MAX_SCOPE_ENTRIES,
    PersonalApiKeyStatus,
} from '@kleinkram/shared';
import {
    IsOptionalStrictBoolean,
    IsSkip,
    IsTake,
    NormalizeUuid,
} from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsDate,
    IsEnum,
    IsIn,
    IsInt,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    ValidateNested,
} from 'class-validator';

export class ApiKeyProjectDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsString()
    name!: string;
}

export class ApiKeyMissionDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty()
    @IsUUID()
    projectUuid!: string;

    @ApiProperty()
    @IsString()
    projectName!: string;
}

export class PersonalApiKeyDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty({
        description:
            'Prefix and last four characters of the key, e.g. `kkp_…a1b2`. Kleinkram stores only a hash of the key, so the key itself cannot be shown again.',
    })
    @IsString()
    displayHint!: string;

    @ApiProperty({
        description:
            'Whether the key reaches every project its owner can access, including projects the owner gets access to later.',
    })
    @IsBoolean()
    allProjects!: boolean;

    @ApiProperty({
        type: () => [ApiKeyProjectDto],
        description:
            'The projects the key reaches, with all their missions. Projects deleted since are left out.',
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ApiKeyProjectDto)
    projects!: ApiKeyProjectDto[];

    @ApiProperty({
        type: () => [ApiKeyMissionDto],
        description:
            'The single missions the key reaches. Missions deleted since are left out.',
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ApiKeyMissionDto)
    missions!: ApiKeyMissionDto[];

    @ApiProperty({
        enum: AccessGroupRights,
        description:
            "The highest right the key grants. A request also needs the owner's own right at the time it is made.",
    })
    @IsEnum(AccessGroupRights)
    rights!: AccessGroupRights;

    @ApiProperty({ enum: PersonalApiKeyStatus })
    @IsEnum(PersonalApiKeyStatus)
    status!: PersonalApiKeyStatus;

    @ApiProperty()
    @IsDate()
    @Type(() => Date)
    createdAt!: Date;

    @ApiProperty()
    @IsDate()
    @Type(() => Date)
    expiresAt!: Date;

    @ApiProperty({ required: false, nullable: true })
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    revokedAt!: Date | null;

    @ApiProperty({
        required: false,
        nullable: true,
        description:
            'When the key was last used, to the minute: it is recorded at most once a minute.',
    })
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    lastUsedAt!: Date | null;

    @ApiProperty({
        required: false,
        nullable: true,
        description:
            'Client address of that request. Behind a reverse proxy, the API sees the real address only if `TRUST_PROXY` names that proxy.',
    })
    @IsOptional()
    @IsString()
    lastUsedIp!: string | null;

    @ApiProperty({
        required: false,
        nullable: true,
        description:
            'The `kleinkram-client-version` header of that request, e.g. the version of `klein`.',
    })
    @IsOptional()
    @IsString()
    lastUsedClient!: string | null;
}

export class PersonalApiKeysDto implements Paginated<PersonalApiKeyDto> {
    @ApiProperty({
        type: () => [PersonalApiKeyDto],
        description:
            'Active keys, then keys revoked or expired in the last 30 days, newest first.',
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => PersonalApiKeyDto)
    data!: PersonalApiKeyDto[];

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

export class CreatePersonalApiKeyDto {
    @ApiProperty({ maxLength: 100 })
    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    name!: string;

    @ApiProperty({
        description:
            'When the key stops working; at most 365 days after its creation.',
    })
    @IsDate()
    @Type(() => Date)
    expiresAt!: Date;

    @ApiProperty({
        description:
            'Reach every project you can access. Leave out `projectUuids` and `missionUuids` then.',
    })
    @IsOptionalStrictBoolean()
    allProjects?: boolean;

    @ApiProperty({ type: [String], required: false })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(API_KEY_MAX_SCOPE_ENTRIES)
    @IsUUID('all', { each: true })
    @NormalizeUuid()
    projectUuids?: string[];

    @ApiProperty({ type: [String], required: false })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(API_KEY_MAX_SCOPE_ENTRIES)
    @IsUUID('all', { each: true })
    @NormalizeUuid()
    missionUuids?: string[];

    @ApiProperty({ enum: AccessGroupRights })
    @IsIn([
        AccessGroupRights.READ,
        AccessGroupRights.CREATE,
        AccessGroupRights.WRITE,
        AccessGroupRights.DELETE,
    ])
    @Type(() => Number)
    @IsInt()
    rights!: AccessGroupRights;
}

export class RenamePersonalApiKeyDto {
    @ApiProperty({ maxLength: 100 })
    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    name!: string;
}

export class RegeneratePersonalApiKeyDto {
    @ApiProperty({
        description:
            'When the new key stops working; at most 365 days from now.',
    })
    @IsDate()
    @Type(() => Date)
    expiresAt!: Date;
}

export class CreatedPersonalApiKeyDto {
    @ApiProperty({
        description:
            'The key itself. It is returned only here: Kleinkram stores a hash of it.',
    })
    @IsString()
    key!: string;

    @ApiProperty({ type: () => PersonalApiKeyDto })
    @ValidateNested()
    @Type(() => PersonalApiKeyDto)
    apiKey!: PersonalApiKeyDto;
}

export class ApiKeyRequestDto {
    @ApiProperty()
    @IsDate()
    @Type(() => Date)
    createdAt!: Date;

    @ApiProperty()
    @IsString()
    method!: string;

    @ApiProperty({ description: 'Path and query of the request.' })
    @IsString()
    url!: string;

    @ApiProperty({ description: 'The HTTP status of the response.' })
    @IsInt()
    status!: number;

    @ApiProperty({
        required: false,
        nullable: true,
        description:
            'Client address of the request. Behind a reverse proxy, the API sees the real address only if `TRUST_PROXY` names that proxy.',
    })
    @IsOptional()
    @IsString()
    ip!: string | null;
}

export class ApiKeyRequestsDto implements Paginated<ApiKeyRequestDto> {
    @ApiProperty({
        type: () => [ApiKeyRequestDto],
        description: 'Newest first; requests are kept for 90 days.',
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => ApiKeyRequestDto)
    data!: ApiKeyRequestDto[];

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
