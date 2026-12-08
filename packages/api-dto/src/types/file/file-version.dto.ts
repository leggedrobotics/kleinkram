/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { UserDto } from '@api-dto/user/user.dto';
import { FileOrigin, FileState, FileType } from '@kleinkram/shared';
import { IsStrictBoolean } from '@kleinkram/validation';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Transform, Type } from 'class-transformer';
import {
    IsBoolean,
    IsDate,
    IsEnum,
    IsNumber,
    IsOptional,
    IsString,
    ValidateNested,
} from 'class-validator';
import { durationSeconds } from './date-values';

@Expose()
export class FileVersionDto {
    @ApiProperty()
    @IsString()
    @Expose()
    uuid!: string;

    @ApiProperty()
    @IsString()
    @Expose()
    fileUuid!: string;

    @ApiProperty()
    @IsNumber()
    @Expose()
    versionNumber!: number;

    @ApiProperty()
    @IsNumber()
    @Expose()
    size!: number;

    @ApiProperty({
        format: 'FileType',
        enum: FileType,
    })
    @IsEnum(FileType)
    @Expose()
    type!: FileType;

    @ApiProperty({
        format: 'FileState',
        enum: FileState,
    })
    @IsEnum(FileState)
    @Expose()
    state!: FileState;

    @ApiPropertyOptional()
    @IsString()
    @IsOptional()
    @Expose()
    stateComment?: string | null;

    @ApiPropertyOptional()
    @IsString()
    @IsOptional()
    @Expose()
    hash?: string | null;

    @ApiPropertyOptional({
        format: 'FileOrigin',
        enum: FileOrigin,
    })
    @IsEnum(FileOrigin)
    @IsOptional()
    @Expose()
    origin?: FileOrigin | null;

    @ApiProperty({
        description:
            'Deprecated: the recording start where it is known, the upload ' +
            'time otherwise.',
        deprecated: true,
    })
    @IsDate()
    @Expose()
    date!: Date;

    @ApiPropertyOptional()
    @IsDate()
    @IsOptional()
    @Expose()
    recordingStartDate?: Date | null;

    @ApiPropertyOptional()
    @IsDate()
    @IsOptional()
    @Expose()
    recordingEndDate?: Date | null;

    @ApiPropertyOptional({
        nullable: true,
        description:
            'Length of the recording in seconds, also for recordings in ' +
            'simulation time, which have no dates',
    })
    @IsNumber()
    @IsOptional()
    @Expose()
    @Transform(
        ({ value, obj }) =>
            obj.recordingDurationSeconds ??
            value ??
            durationSeconds(obj.recordingStartDate, obj.recordingEndDate),
    )
    durationSeconds?: number | null;

    @ApiProperty()
    @IsDate()
    @Expose()
    createdAt!: Date;

    @ApiProperty()
    @IsDate()
    @Expose()
    updatedAt!: Date;

    @ApiPropertyOptional({
        type: () => UserDto,
        nullable: true,
        description: 'Who uploaded or restored the version',
    })
    @ValidateNested()
    @IsOptional()
    @Type(() => UserDto)
    @Expose()
    author?: UserDto | null;

    @ApiProperty({
        description:
            'The content is still being copied from another file. Such a version is ended by deleting the file, not by canceling an upload.',
    })
    @IsBoolean()
    @Expose()
    // a DTO that is serialized again keeps the value it was built with
    @Transform(
        ({
            value,
            obj,
        }: {
            value?: boolean;
            obj: { copySourceVersionUuid?: string | null };
        }) => value ?? obj.copySourceVersionUuid != null,
    )
    copying!: boolean;

    @ApiProperty({ description: 'Excluded from the automatic deletion' })
    @IsBoolean()
    @Expose()
    keepForever!: boolean;

    @ApiPropertyOptional({
        nullable: true,
        description: 'When the version is deleted automatically',
    })
    @IsDate()
    @IsOptional()
    @Expose()
    expiresAt?: Date | null;
}

export class KeepFileVersionDto {
    @ApiProperty({
        description: 'Whether to exclude the version from automatic deletion',
    })
    @IsStrictBoolean()
    keepForever!: boolean;
}

export class FileVersionResponseDto {
    @ApiProperty()
    @IsBoolean()
    @Expose()
    success!: boolean;
}
