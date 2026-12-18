import { parseJsonObject } from '@api-dto/parse-json-object';
import { ProjectQueryDto } from '@api-dto/project/project-query.dto';
import { DateField } from '@kleinkram/shared';
import {
    IsRecordStringString,
    NormalizeUuid,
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
    IsNotEmptyObject,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

export class MissionQueryDto extends ProjectQueryDto {
    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsUUID('4', { each: true })
    @ApiProperty({ required: false })
    @NormalizeUuid()
    missionUuids?: string[];

    @IsOptional()
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
    @IsArray()
    @ArrayNotEmpty()
    @IsString({ each: true })
    @ApiProperty({ required: false })
    missionPatterns?: string[];

    @IsOptional()
    @IsNotEmptyObject()
    @IsRecordStringString()
    @ApiProperty({ required: false })
    metadata?: Record<string, string>;

    @IsOptional()
    @TransformToBoolean()
    @IsBoolean()
    @ApiProperty({
        required: false,
        description: 'Return minimal mission info',
    })
    minimal?: boolean;

    @IsOptional()
    @IsUUID('4')
    @ApiProperty({ required: false, description: 'Project UUID to filter by' })
    @NormalizeUuid()
    projectUuid?: string;

    @IsOptional()
    @IsUUID('4')
    @ApiProperty({
        required: false,
        description: 'Backwards-compatible Project UUID',
    })
    @NormalizeUuid()
    uuid?: string;

    @IsOptional()
    @IsDate()
    @Type(() => Date)
    @ApiProperty({
        required: false,
        description: 'Start of the time range to filter by, see dateField',
    })
    startDate?: Date;

    @IsOptional()
    @IsDate()
    @Type(() => Date)
    @ApiProperty({
        required: false,
        description: 'End of the time range to filter by, see dateField',
    })
    endDate?: Date;

    @IsOptional()
    @IsEnum(DateField)
    @ApiProperty({
        required: false,
        enum: DateField,
        description:
            'Time that startDate and endDate apply to. `recorded` (default) ' +
            'matches recordings that overlap the range and never matches ' +
            'entities without a recording time.',
    })
    dateField?: DateField;

    @IsOptional()
    @IsEnum(['ASC', 'DESC'])
    @ApiProperty({ required: false, enum: ['ASC', 'DESC'] })
    sortDirection?: 'ASC' | 'DESC';
}

/**
 * A condition on one column of the mission list. Which keys a column takes
 * depends on its kind, see {@link MissionListQueryDto.filters}.
 */
export interface MissionColumnFilter {
    /** Text columns: the value contains this text, ignoring case. */
    contains?: string | undefined;
    /** Number columns: the value is at least this. */
    min?: number | undefined;
    /** Number columns: the value is at most this. */
    max?: number | undefined;
    /** Date columns: the value is at or after this. */
    from?: string | undefined;
    /** Date columns: the value is at or before this. */
    to?: string | undefined;
    /** Boolean columns: the value is this. */
    equals?: boolean | undefined;
    /** Any column that can be empty: whether it has a value. */
    isSet?: boolean | undefined;
}

export class MissionListQueryDto extends MissionQueryDto {
    @IsOptional()
    @Transform(({ value }) => parseJsonObject(value))
    @IsObject()
    @ApiProperty({
        required: false,
        type: 'string',
        description:
            'JSON object of column filters, all of which must match. Keys are ' +
            'the columns sortBy takes: `name`, `creator`, `projectName` (text: ' +
            '`contains`), `filesCount`, `size`, `missingMetadata` (number: ' +
            '`min`, `max`), `createdAt`, `updatedAt` (instant: `from`, `to` as ' +
            'ISO 8601), `recordingStartDate` (the recording overlaps `from`..' +
            '`to`; `isSet`) and `metadata:<metadataTypeUuid>`, which needs ' +
            'exactly one project. A metadata type filters like its datatype: ' +
            'STRING, LINK and LOCATION by `contains`, NUMBER by `min`/`max`, ' +
            'DATE by `from`/`to` as YYYY-MM-DD, both days included, BOOLEAN by ' +
            '`equals`; every one also by `isSet`. Example: ' +
            '`{"filesCount":{"min":1},"metadata:<uuid>":{"contains":"anymal"}}`',
    })
    filters?: Record<string, MissionColumnFilter>;
}
