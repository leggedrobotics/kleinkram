import { UserDto } from '@api-dto/user/user.dto';
import { FileOrigin, FileState, FileType } from '@kleinkram/shared';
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

    @ApiProperty()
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
    // the raw value: implicit conversion turns the string 'false' into true
    @Transform(({ obj }: { obj: { keepForever: unknown } }) => obj.keepForever)
    @IsBoolean()
    keepForever!: boolean;
}

export class FileVersionResponseDto {
    @ApiProperty()
    @IsBoolean()
    @Expose()
    success!: boolean;
}
