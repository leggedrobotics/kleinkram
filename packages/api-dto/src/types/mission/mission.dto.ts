/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */
import { MetadataDto } from '@api-dto/metadata/metadata.dto';
import { Paginated } from '@api-dto/pagination';
import { ProjectDto } from '@api-dto/project/base-project.dto';
import { UserDto } from '@api-dto/user/user.dto';
import { IsSkip, IsTake } from '@kleinkram/validation';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Transform, Type, plainToInstance } from 'class-transformer';
import {
    IsDate,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

@Expose()
export class MinimumMissionDto {
    @ApiProperty()
    @IsUUID()
    @Expose()
    uuid!: string;

    @ApiProperty()
    @IsString()
    @Expose()
    name!: string;
}

@Expose()
export class MissionDto extends MinimumMissionDto {
    @ApiProperty({
        description: 'The project the mission belongs to',
        type: () => ProjectDto,
    })
    @ValidateNested()
    @Type(() => ProjectDto)
    @Expose()
    project!: ProjectDto;

    @ApiProperty()
    @IsDate()
    @Expose()
    createdAt!: Date;

    @ApiProperty()
    @IsDate()
    @Expose()
    updatedAt!: Date;

    @ApiPropertyOptional({
        nullable: true,
        description:
            'First message timestamp over the current versions of the ' +
            'mission files, null when none of them has one',
    })
    @IsDate()
    @IsOptional()
    @Expose()
    @Transform(({ value, obj }) => obj.recordingStartDate ?? value ?? null)
    recordingStartDate!: Date | null;

    @ApiPropertyOptional({
        nullable: true,
        description:
            'Last message timestamp over the current versions of the ' +
            'mission files, null when none of them has one',
    })
    @IsDate()
    @IsOptional()
    @Expose()
    @Transform(({ value, obj }) => obj.recordingEndDate ?? value ?? null)
    recordingEndDate!: Date | null;

    @ApiProperty({
        description: 'Metadata of the mission',
        type: () => [MetadataDto],
    })
    @ValidateNested()
    @Type(() => MetadataDto)
    @Expose()
    metadata!: MetadataDto[];

    @ApiProperty({
        description: 'Deprecated alias for metadata.',
        type: () => [MetadataDto],
        deprecated: true,
    })
    @ValidateNested()
    @Type(() => MetadataDto)
    @Expose()
    @Transform(({ obj }) =>
        obj.metadata
            ? plainToInstance(MetadataDto, obj.metadata as object[], {
                  excludeExtraneousValues: true,
              })
            : undefined,
    )
    tags!: MetadataDto[];
}

@Expose()
export class MissionWithCreatorDto extends MissionDto {
    @ApiProperty({
        description: 'The creator of the mission',
        type: () => UserDto,
    })
    @ValidateNested()
    @Type(() => UserDto)
    @Expose()
    creator!: UserDto;
}

@Expose()
export class FlatMissionDto extends MissionWithCreatorDto {
    @ApiProperty({
        description:
            'Number of files in the mission, listed by GET /files?missionUUID=',
    })
    @IsNumber()
    @Expose()
    @Transform(({ value, obj }) => obj.fileCount ?? value ?? 0)
    filesCount!: number;

    @ApiProperty({
        description:
            'Total size in bytes of the current versions of the files in the mission',
    })
    @IsInt()
    @Expose()
    @Transform(({ value, obj }) => obj.size ?? value ?? 0)
    size!: number;

    @ApiPropertyOptional({
        nullable: true,
        description:
            'The file marked as the README of the mission, a Markdown file ' +
            'or a PDF. Null if none is marked: the file called README.md is ' +
            'the README then, if there is one.',
    })
    @IsUUID()
    @IsOptional()
    @Expose()
    @Transform(({ value, obj }) => obj.readmeFileUuid ?? value ?? null)
    readmeFileUuid!: string | null;
}

export class MissionsDto implements Paginated<FlatMissionDto> {
    @ApiProperty()
    @IsNumber()
    count!: number;

    @ApiProperty({
        description: 'List of missions',
        type: () => FlatMissionDto,
    })
    @ValidateNested()
    @Type(() => FlatMissionDto)
    data!: FlatMissionDto[];

    @ApiProperty()
    @IsSkip()
    skip!: number;

    @ApiProperty()
    @IsTake()
    take!: number;
}

export class MinimumMissionsDto implements Paginated<MinimumMissionDto> {
    @ApiProperty()
    @IsNumber()
    count!: number;

    @ApiProperty({
        description: 'List of missions',
        type: () => MinimumMissionDto,
    })
    @ValidateNested()
    @Type(() => MinimumMissionDto)
    data!: MinimumMissionDto[];

    @ApiProperty()
    @IsSkip()
    skip!: number;

    @ApiProperty()
    @IsTake()
    take!: number;
}
