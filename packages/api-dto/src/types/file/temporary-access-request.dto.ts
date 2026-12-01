import { IsOptionalStrictBoolean } from '@api-dto/system-settings.dto';
import { FileSource, MAX_FILES_PER_UPLOAD_REQUEST } from '@kleinkram/shared';
import {
    IsNoValidUUID,
    IsValidFileName,
    NormalizeUuid,
} from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    ArrayMaxSize,
    IsArray,
    IsEnum,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Min,
} from 'class-validator';

export class TemporaryAccessRequestDto {
    @IsArray()
    @ArrayMaxSize(MAX_FILES_PER_UPLOAD_REQUEST)
    @IsString({ each: true })
    @IsNotEmpty({ each: true })
    @IsNoValidUUID({ each: true })
    @IsValidFileName({ each: true })
    @ApiProperty({
        description: 'Filenames for which to generate temporary access',
        maxItems: MAX_FILES_PER_UPLOAD_REQUEST,
    })
    filenames!: string[];

    @IsUUID()
    @ApiProperty({
        description:
            'UUID of the mission for which to generate temporary access',
    })
    @NormalizeUuid()
    missionUUID!: string;

    @IsEnum(FileSource)
    @IsOptional()
    @ApiProperty({
        description: 'Source of the upload (CLI, Web Interface, etc.)',
        required: false,
        enum: FileSource,
    })
    source?: FileSource;

    @IsInt({ each: true })
    @Min(0, { each: true })
    @IsArray()
    @ArrayMaxSize(MAX_FILES_PER_UPLOAD_REQUEST)
    @IsOptional()
    @ApiProperty({
        description:
            'Sizes of the files in bytes matching the order of filenames',
        required: false,
        type: [Number],
        maxItems: MAX_FILES_PER_UPLOAD_REQUEST,
    })
    fileSizes?: number[];

    @IsOptionalStrictBoolean()
    @ApiProperty({
        description:
            'Upload the files as a new version of the existing files with the ' +
            'same name instead of rejecting them as duplicates',
        required: false,
        default: false,
    })
    newVersion?: boolean;
}
