import { DataType } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    IsArray,
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

/**
 * One metadata field name across the projects a user can read. Projects own
 * their fields, so a name can exist in many projects and, rarely, with
 * different datatypes. Searching by the name matches all of them; each
 * project's values are compared in that project's datatype.
 */
export class MetadataFieldDto {
    @ApiProperty({ description: 'Field name as most projects spell it' })
    @IsString()
    name!: string;

    @ApiProperty({
        enum: DataType,
        isArray: true,
        description: 'Datatypes of the field; more than one is a conflict',
    })
    @IsArray()
    @IsEnum(DataType, { each: true })
    datatypes!: DataType[];

    @ApiProperty({ description: 'Number of projects that have the field' })
    @IsInt()
    projectCount!: number;

    @ApiProperty({
        isArray: true,
        description: 'Uuids of the per-project metadata types with this name',
    })
    @IsArray()
    @IsUUID('all', { each: true })
    metadataTypeUuids!: string[];
}

export class MetadataFieldsDto {
    @ApiProperty({ type: () => [MetadataFieldDto] })
    @ValidateNested({ each: true })
    @Type(() => MetadataFieldDto)
    data!: MetadataFieldDto[];
}

export class MetadataFieldsQueryDto {
    @ApiProperty({
        required: false,
        isArray: true,
        description: 'Limit to these projects (default: all readable ones)',
    })
    @IsOptional()
    @Transform(({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.split(',').filter(Boolean) : value,
    )
    @NormalizeUuid()
    @IsUUID('all', { each: true })
    projectUuids?: string[];
}
