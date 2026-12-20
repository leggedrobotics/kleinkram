import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    ValidateNested,
} from 'class-validator';

/**
 * Who may use and change a layout, in Lichtblick's terms. Kleinkram lists
 * only layouts shared with the project: `ORG_WRITE` for users who can write
 * to the project, `ORG_READ` for everyone else.
 */
export enum LichtblickLayoutPermission {
    CREATOR_WRITE = 'CREATOR_WRITE',
    ORG_READ = 'ORG_READ',
    ORG_WRITE = 'ORG_WRITE',
}

const LAYOUT_NAME_MAX_LENGTH = 255;

/** Request body of `POST /integrations/lichtblick/workspaces/{workspace}/layout`. */
export class CreateLichtblickLayoutDto {
    @ApiProperty({ description: 'Id Lichtblick gave the layout' })
    @IsUUID()
    @NormalizeUuid()
    layoutId!: string;

    @ApiProperty({ maxLength: LAYOUT_NAME_MAX_LENGTH })
    @IsString()
    @IsNotEmpty()
    @MaxLength(LAYOUT_NAME_MAX_LENGTH)
    name!: string;

    @ApiProperty({
        description: 'Lichtblick layout data, stored unchanged',
        type: Object,
    })
    @IsObject()
    data!: Record<string, unknown>;

    @ApiProperty({
        enum: LichtblickLayoutPermission,
        required: false,
        description:
            'Ignored: what a user may do follows from their rights on the project',
    })
    @IsOptional()
    @IsEnum(LichtblickLayoutPermission)
    permission?: LichtblickLayoutPermission;
}

/** Request body of `PUT /integrations/lichtblick/layouts/{id}`. */
export class UpdateLichtblickLayoutDto {
    @ApiProperty({ required: false, maxLength: LAYOUT_NAME_MAX_LENGTH })
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    @MaxLength(LAYOUT_NAME_MAX_LENGTH)
    name?: string;

    @ApiProperty({ required: false, type: Object })
    @IsOptional()
    @IsObject()
    data?: Record<string, unknown>;

    @ApiProperty({
        enum: LichtblickLayoutPermission,
        required: false,
        description:
            'Ignored: what a user may do follows from their rights on the project',
    })
    @IsOptional()
    @IsEnum(LichtblickLayoutPermission)
    permission?: LichtblickLayoutPermission;
}

export class LichtblickLayoutDto {
    @ApiProperty({ description: 'UUID of the layout in Kleinkram' })
    @IsUUID()
    id!: string;

    @ApiProperty({ description: 'Id Lichtblick gave the layout' })
    @IsUUID()
    layoutId!: string;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty({ type: Object })
    @IsObject()
    data!: Record<string, unknown>;

    @ApiProperty({ description: 'UUID of the project' })
    @IsUUID()
    workspace!: string;

    @ApiProperty({
        enum: LichtblickLayoutPermission,
        description:
            '`ORG_WRITE` if the requesting user can write to the project, otherwise `ORG_READ`',
    })
    @IsEnum(LichtblickLayoutPermission)
    permission!: LichtblickLayoutPermission;

    @ApiProperty({ description: 'ISO 8601 timestamp' })
    @IsString()
    createdAt!: string;

    @ApiProperty({
        description:
            'ISO 8601 timestamp. Lichtblick compares it as a string to see whether its copy is current.',
    })
    @IsString()
    updatedAt!: string;
}

/**
 * Every response of the Lichtblick layout API wraps its payload in this
 * envelope, which Lichtblick unwraps.
 */
class LichtblickEnvelopeDto {
    @ApiProperty({ description: 'ISO 8601 timestamp of the response' })
    @IsString()
    timestamp!: string;

    @ApiProperty({ description: 'Path of the request' })
    @IsString()
    path!: string;
}

export class LichtblickLayoutListResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({ type: [LichtblickLayoutDto] })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => LichtblickLayoutDto)
    data!: LichtblickLayoutDto[];
}

export class LichtblickLayoutResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({ type: LichtblickLayoutDto })
    @ValidateNested()
    @Type(() => LichtblickLayoutDto)
    data!: LichtblickLayoutDto;
}

export class LichtblickSavedLayoutDto {
    @ApiProperty({ type: LichtblickLayoutDto })
    @ValidateNested()
    @Type(() => LichtblickLayoutDto)
    layout!: LichtblickLayoutDto;
}

export class LichtblickSavedLayoutResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({ type: LichtblickSavedLayoutDto })
    @ValidateNested()
    @Type(() => LichtblickSavedLayoutDto)
    data!: LichtblickSavedLayoutDto;
}

export class LichtblickDeletedLayoutResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({ description: 'Whether the layout existed' })
    @IsBoolean()
    data!: boolean;
}

export class LichtblickFavoriteLayoutsDto {
    @ApiProperty({
        description: 'UUIDs of the layouts the user starred',
        type: [String],
    })
    @IsArray()
    @IsUUID('all', { each: true })
    favoriteLayouts!: string[];
}

export class LichtblickFavoriteLayoutsResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({ type: LichtblickFavoriteLayoutsDto })
    @ValidateNested()
    @Type(() => LichtblickFavoriteLayoutsDto)
    data!: LichtblickFavoriteLayoutsDto;
}

export class LichtblickExtensionListResponseDto extends LichtblickEnvelopeDto {
    @ApiProperty({
        description: 'Always empty: Kleinkram stores no Lichtblick extensions',
        type: [Object],
    })
    @IsArray()
    data!: never[];
}
