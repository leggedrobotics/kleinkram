import { AuditCredentialDto } from '@api-dto/audit-credential.dto';
import { AuditArea } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsDate,
    IsEnum,
    IsInt,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    Max,
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator';

export const MAX_SYSTEM_AUDIT_LOG_TAKE = 100;

/** Filters and paging of an audit log, newest first: the audit log of a project or mission takes these. */
export class AuditLogPageQueryDto {
    @ApiProperty({
        required: false,
        default: 50,
        maximum: MAX_SYSTEM_AUDIT_LOG_TAKE,
    })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(MAX_SYSTEM_AUDIT_LOG_TAKE)
    take?: number;

    @ApiProperty({
        required: false,
        description:
            'Opaque cursor from `nextCursor` of the previous page: return the entries after it.',
    })
    @IsOptional()
    @IsString()
    @MaxLength(100)
    cursor?: string;

    @ApiProperty({
        required: false,
        description:
            'Return only entries newer than this time, oldest of them last. Used to poll for new entries.',
    })
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    newerThan?: Date;

    @ApiProperty({ required: false, description: 'Earliest time, inclusive' })
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    from?: Date;

    @ApiProperty({ required: false, description: 'Latest time, exclusive' })
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    to?: Date;

    @ApiProperty({
        required: false,
        description: 'Event type, e.g. `DELETED` or `ADD_USER`',
    })
    @IsOptional()
    @IsString()
    @MaxLength(64)
    type?: string;

    @ApiProperty({ required: false, description: 'Only events by this user' })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    actorUuid?: string;

    @ApiProperty({
        required: false,
        description:
            'Only events made with this personal API key, and the creation, renaming, regeneration and revocation of the key',
    })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    apiKeyUuid?: string;
}

/** Filters and paging of the instance-wide audit log. */
export class SystemAuditLogQueryDto extends AuditLogPageQueryDto {
    @ApiProperty({ required: false, enum: AuditArea })
    @IsOptional()
    @IsEnum(AuditArea)
    area?: AuditArea;

    @ApiProperty({
        required: false,
        description:
            'Case-insensitive match on the file, group, mission or project the entry is about, or the name or email of the account a sign-in event is for',
    })
    @IsOptional()
    @IsString()
    @MaxLength(200)
    search?: string;
}

export class SystemAuditLogReferenceDto {
    @ApiProperty({ nullable: true, type: String })
    @IsOptional()
    @IsUUID()
    uuid!: string | null;

    @ApiProperty({
        description:
            'The name now, or when the event was written if the item is gone',
    })
    @IsString()
    name!: string;
}

export class SystemAuditLogTargetDto {
    @ApiProperty({
        enum: ['file', 'group', 'instance', 'project', 'mission', 'user'],
        description:
            'What the entry is about; `user` is the account a sign-in event is for',
    })
    @IsString()
    kind!: 'file' | 'group' | 'instance' | 'project' | 'mission' | 'user';

    @ApiProperty({
        nullable: true,
        type: String,
        description:
            'Null for the instance, for deleted items and for sign-ins refused to someone without an account',
    })
    @IsOptional()
    @IsUUID()
    uuid!: string | null;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty({ required: false, type: SystemAuditLogReferenceDto })
    @IsOptional()
    @ValidateNested()
    @Type(() => SystemAuditLogReferenceDto)
    mission?: SystemAuditLogReferenceDto;

    @ApiProperty({ required: false, type: SystemAuditLogReferenceDto })
    @IsOptional()
    @ValidateNested()
    @Type(() => SystemAuditLogReferenceDto)
    project?: SystemAuditLogReferenceDto;
}

export class SystemAuditLogEntryDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty({ enum: AuditArea })
    @IsEnum(AuditArea)
    area!: AuditArea;

    @ApiProperty({
        description:
            'Event type within the area: a `FileEventType`, `AccessGroupEventType`, `SystemEventType`, `ProjectEventType` or `AuthEventType`',
    })
    @IsString()
    type!: string;

    @ApiProperty()
    @IsDate()
    @Type(() => Date)
    createdAt!: Date;

    @ApiProperty({
        description:
            'When the event happened, in microseconds since 1970-01-01 UTC. Entries sort by this, then by `uuid`, both descending; `createdAt` alone cannot tell apart events in the same millisecond',
    })
    @IsInt()
    sortKey!: number;

    @ApiProperty({
        nullable: true,
        type: SystemAuditLogReferenceDto,
        description: 'The user who caused the event; null for Kleinkram itself',
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => SystemAuditLogReferenceDto)
    actor!: SystemAuditLogReferenceDto | null;

    @ApiProperty({
        nullable: true,
        type: SystemAuditLogReferenceDto,
        description:
            'The action run that caused the event, named after its template',
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => SystemAuditLogReferenceDto)
    action!: SystemAuditLogReferenceDto | null;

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

    @ApiProperty({ type: SystemAuditLogTargetDto })
    @ValidateNested()
    @Type(() => SystemAuditLogTargetDto)
    target!: SystemAuditLogTargetDto;

    @ApiProperty({
        description:
            'Event-specific values as recorded, e.g. old and new filename or the rights granted. Project events hold `{ <field>: { before, after } }` for each field that changed.',
    })
    @IsObject()
    details!: Record<string, unknown>;

    @ApiProperty({
        type: [SystemAuditLogReferenceDto],
        description:
            'Users and projects the details refer to by UUID, with their current names',
    })
    @ValidateNested({ each: true })
    @Type(() => SystemAuditLogReferenceDto)
    references!: SystemAuditLogReferenceDto[];

    @ApiProperty({
        nullable: true,
        type: String,
        description:
            'Client address of the request that caused the event; null if the worker or a background job caused it',
    })
    @IsOptional()
    @IsString()
    ipAddress!: string | null;

    @ApiProperty({
        nullable: true,
        type: String,
        description:
            'User agent of the request that caused the event, at most 512 characters; null like `ipAddress`',
    })
    @IsOptional()
    @IsString()
    userAgent!: string | null;
}

export class SystemAuditLogDto {
    @ApiProperty({
        type: [SystemAuditLogEntryDto],
        description: 'Newest first',
    })
    @ValidateNested({ each: true })
    @Type(() => SystemAuditLogEntryDto)
    data!: SystemAuditLogEntryDto[];

    @ApiProperty({
        nullable: true,
        type: String,
        description:
            'Pass as `cursor` for the next, older page; null on the last page',
    })
    @IsOptional()
    @IsString()
    nextCursor!: string | null;
}
