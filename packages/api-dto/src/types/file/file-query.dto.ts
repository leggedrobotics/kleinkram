import { MissionQueryDto } from '@api-dto/mission/mission-query.dto';
import { FileState, HealthStatus } from '@kleinkram/shared';
import {
    NormalizeUuid,
    normalizeUuidKeys,
    TransformToBoolean,
} from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    ArrayNotEmpty,
    IsArray,
    IsBoolean,
    IsDate,
    IsEnum,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

/** Query parameters carry objects as JSON strings. */
const parseJsonObject = (value: unknown): unknown => {
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }
    return value;
};

export class FileQueryDto extends MissionQueryDto {
    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsUUID('4', { each: true })
    @ApiProperty({ required: false })
    @NormalizeUuid()
    fileUuids?: string[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsString({ each: true })
    @ApiProperty({ required: false })
    filePatterns?: string[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsString({ each: true })
    @ApiProperty({ required: false })
    fileExtensions?: string[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsString({ each: true })
    @ApiProperty({ required: false })
    topicPatterns?: string[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsString({ each: true })
    @ApiProperty({ required: false })
    categoryPatterns?: string[];

    // Filters consolidated from FilteredFilesQueryDto
    @IsOptional()
    @IsString()
    @ApiProperty({ required: false, description: 'Filter for Filename' })
    fileName?: string;

    @IsOptional()
    @IsUUID('4')
    @ApiProperty({
        required: false,
        description: 'UUID of Project to filter by',
    })
    @NormalizeUuid()
    projectUUID?: string;

    @IsOptional()
    @IsUUID('4')
    @ApiProperty({
        required: false,
        description: 'UUID of Mission to filter by',
    })
    @NormalizeUuid()
    missionUUID?: string;

    @IsOptional()
    @IsDate()
    @Type(() => Date)
    @ApiProperty({
        required: false,
        description: 'Date specifying the start of the filtered time range',
    })
    startDate?: Date;

    @IsOptional()
    @IsDate()
    @Type(() => Date)
    @ApiProperty({
        required: false,
        description: 'Date specifying the end of the filtered time range',
    })
    endDate?: Date;

    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'Name of Topics (coma separated)',
    })
    topics?: string;

    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'Message datatypes to filter by (coma separated)',
    })
    messageDatatypes?: string;

    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'File types to filter by (coma separated)',
    })
    fileTypes?: string;

    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'Categories to filter by (coma separated)',
    })
    categories?: string;

    @IsOptional()
    @TransformToBoolean()
    @IsBoolean()
    @ApiProperty({
        required: false,
        description:
            'Returned File needs all specified topics (true) or any specified topics (false)',
    })
    matchAllTopics = false;

    @IsOptional()
    @Transform(({ value }) => normalizeUuidKeys(parseJsonObject(value)))
    @IsObject()
    @ApiProperty({
        required: false,
        description:
            'Metadata type uuid to the value the mission must have. Unlike ' +
            '`metadata`, which is keyed by type name, all entries must match.',
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    metadataByTypeUuid?: Record<string, any>;

    @IsOptional()
    @Transform(({ value }) => normalizeUuidKeys(parseJsonObject(value)))
    @IsObject()
    @ApiProperty({
        required: false,
        description:
            'Deprecated alias for metadataByTypeUuid. Ignored when ' +
            'metadataByTypeUuid is given.',
        deprecated: true,
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tags?: Record<string, any>;

    @IsOptional()
    @IsEnum(HealthStatus)
    @ApiProperty({
        required: false,
        enum: HealthStatus,
        description: 'File health',
    })
    health?: HealthStatus;

    @IsOptional()
    @IsString()
    @ApiProperty({ required: false })
    sort?: string;

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsEnum(FileState, { each: true })
    @ApiProperty({
        required: false,
        isArray: true,
        enum: FileState,
        description: 'File states to include (whitelist)',
    })
    includeStates?: FileState[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsEnum(FileState, { each: true })
    @ApiProperty({
        required: false,
        isArray: true,
        enum: FileState,
        description: 'File states to exclude (blacklist)',
    })
    excludeStates?: FileState[];
}
