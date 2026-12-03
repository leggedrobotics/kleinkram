import { IsOptionalStrictBoolean } from '@api-dto/system-settings.dto';
import { DataType } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsIn,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
} from 'class-validator';

/**
 * Types a metadata value can have. `ANY` is only used by the UI as "no type
 * selected yet": a metadata type of type `ANY` couldn't hold any value.
 */
export const VALUE_DATA_TYPES = Object.values(DataType).filter(
    (type) => type !== DataType.ANY,
);

/** Body of `POST /projects/:uuid/metadata-types`. */
export class CreateMetadataTypeDto {
    @ApiProperty({
        description: 'Field name, unique within the project (case-insensitive)',
    })
    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    name!: string;

    @ApiProperty({
        description: 'Data type of the values',
        enum: VALUE_DATA_TYPES,
    })
    @IsIn(VALUE_DATA_TYPES, {
        message: `type must be one of ${VALUE_DATA_TYPES.join(', ')}`,
    })
    type!: DataType;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string;

    @ApiProperty({
        required: false,
        default: false,
        description: 'Every mission of the project must set this field',
    })
    @IsOptionalStrictBoolean()
    required?: boolean;
}

/**
 * Body of `PATCH /projects/:uuid/metadata-types/:typeUuid`. The datatype can
 * only change while no mission has a value for the field.
 */
export class UpdateMetadataTypeDto {
    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(100)
    name?: string;

    @ApiProperty({ required: false, enum: VALUE_DATA_TYPES })
    @IsOptional()
    @IsIn(VALUE_DATA_TYPES, {
        message: `type must be one of ${VALUE_DATA_TYPES.join(', ')}`,
    })
    type?: DataType;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    description?: string;

    @ApiProperty({ required: false })
    @IsOptionalStrictBoolean()
    required?: boolean;
}

/** Body of `POST /projects/:uuid/metadata-types/copy`. */
export class CopyMetadataTypesDto {
    @ApiProperty({
        description:
            'Project to copy the fields from. Fields whose name already ' +
            'exists in the target project are skipped.',
    })
    @IsUUID()
    @NormalizeUuid()
    sourceProjectUUID!: string;
}
