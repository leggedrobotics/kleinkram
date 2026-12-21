import { AuditCredentialDto } from '@api-dto/audit-credential.dto';
import { UserDto } from '@api-dto/user/user.dto';
import { FileEventType } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsArray,
    IsDate,
    IsEnum,
    IsNumber,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export class FileEventActionDto {
    /** Null once the action run was deleted; `name` still names it. */
    @IsOptional()
    @IsUUID()
    uuid!: string | null;

    @IsOptional()
    @IsString()
    name?: string;

    @IsOptional()
    @ValidateNested()
    @Type(() => UserDto)
    creator?: UserDto;
}

/** The personal API key an event was made with. */
export class FileEventApiKeyDto {
    @IsString()
    name!: string;

    @IsString()
    displayHint!: string;
}

export class FileEventFileDto {
    @IsUUID()
    uuid!: string;

    @IsString()
    filename!: string;

    @IsUUID()
    missionUuid!: string;

    @IsString()
    missionName!: string;

    @IsUUID()
    projectUuid!: string;

    @IsString()
    projectName!: string;
}

/** A mission an event refers to. The names are null if it was deleted. */
export class FileEventMissionDto {
    @IsOptional()
    @IsString()
    missionName!: string | null;

    @IsOptional()
    @IsString()
    projectName!: string | null;
}

export class FileEventDto {
    @IsUUID()
    uuid!: string;

    @IsEnum(FileEventType)
    type!: FileEventType;

    @IsDate()
    @Type(() => Date)
    createdAt!: Date;

    @IsObject()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    details!: Record<string, any>;

    @IsOptional()
    @ValidateNested()
    @Type(() => UserDto)
    actor?: UserDto;

    @IsOptional()
    @ValidateNested()
    @Type(() => FileEventActionDto)
    action?: FileEventActionDto;

    @IsOptional()
    @ValidateNested()
    @Type(() => FileEventApiKeyDto)
    apiKey?: FileEventApiKeyDto;

    @ApiProperty({
        nullable: true,
        type: AuditCredentialDto,
        description:
            'What the request behind the event authenticated with; null if not known',
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => AuditCredentialDto)
    credential!: AuditCredentialDto | null;

    @IsOptional()
    @ValidateNested()
    @Type(() => FileEventFileDto)
    file?: FileEventFileDto;

    /** Missing if there is none, or if the reader has no access to it. */
    @IsOptional()
    @ValidateNested()
    @Type(() => FileEventMissionDto)
    fromMission?: FileEventMissionDto;

    /** Missing if there is none, or if the reader has no access to it. */
    @IsOptional()
    @ValidateNested()
    @Type(() => FileEventMissionDto)
    toMission?: FileEventMissionDto;

    @ApiProperty({
        required: false,
        nullable: true,
        type: String,
        description:
            'Client address of the request that caused the event. Null if the worker or a background job caused it; missing unless the reader is an admin or the actor of the event',
    })
    @IsOptional()
    @IsString()
    ipAddress?: string | null;

    @ApiProperty({
        required: false,
        nullable: true,
        type: String,
        description:
            'User agent of the request that caused the event, at most 512 characters. Null and missing like `ipAddress`',
    })
    @IsOptional()
    @IsString()
    userAgent?: string | null;
}

export class FileEventsDto {
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => FileEventDto)
    data!: FileEventDto[];

    @ApiProperty({
        description:
            'Number of all matching events, including those not in `data`',
    })
    @IsNumber()
    count!: number;
}
