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
