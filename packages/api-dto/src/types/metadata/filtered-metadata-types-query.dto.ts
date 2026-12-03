import { DataType } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsEnum,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    Max,
    Min,
} from 'class-validator';

export class FilteredMetadataTypesQueryDto {
    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'Filter by metadata type name',
    })
    name?: string;

    @IsOptional()
    @IsEnum(DataType)
    @ApiProperty({
        required: false,
        enum: DataType,
        description: 'Filter by metadata type datatype',
    })
    type?: DataType;

    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    @ApiProperty({
        required: false,
        description: 'Only metadata types of this project',
    })
    projectUuid?: string;

    @IsOptional()
    @IsInt()
    @Min(0)
    @Type(() => Number)
    @ApiProperty({ required: false, default: 0 })
    skip = 0;

    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(1000)
    @Type(() => Number)
    @ApiProperty({ required: false, default: 100 })
    take = 100;
}
