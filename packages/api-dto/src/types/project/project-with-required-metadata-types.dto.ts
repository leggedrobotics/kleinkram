/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import { MetadataTypeDto } from '@api-dto/metadata/metadata.dto';
import { ProjectWithCreator } from '@api-dto/project/project-with-creator.dto';
import { ApiProperty } from '@nestjs/swagger';
import { Expose, Transform, Type, plainToInstance } from 'class-transformer';
import { IsBoolean, IsNumber, ValidateNested } from 'class-validator';

interface MetadataTypeLike {
    required?: boolean;
    name?: string;
}

const toDtos = (metadataTypes: MetadataTypeLike[]): MetadataTypeDto[] =>
    // `toSorted` isn't available in this target; the array is new
    [...metadataTypes]
        // eslint-disable-next-line unicorn/no-array-sort
        .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
        .map((metadataType) =>
            plainToInstance(MetadataTypeDto, metadataType, {
                excludeExtraneousValues: true,
            }),
        );

/** All metadata fields of the project (entity: `metadataTypes`). */
const toAllMetadataTypeDtos = (
    project: { metadataTypes?: MetadataTypeLike[] },
    value: unknown,
): MetadataTypeDto[] =>
    toDtos(
        project.metadataTypes ??
            (value as MetadataTypeLike[] | undefined) ??
            [],
    );

/** Only the required ones, derived from `metadataTypes` when present. */
const toRequiredMetadataTypeDtos = (
    project: { metadataTypes?: MetadataTypeLike[] },
    value: unknown,
): MetadataTypeDto[] =>
    toDtos(
        project.metadataTypes === undefined
            ? ((value as MetadataTypeLike[] | undefined) ?? [])
            : project.metadataTypes.filter((type) => type.required),
    );

@Expose()
export class ProjectWithRequiredMetadataTypesDto extends ProjectWithCreator {
    @ApiProperty({
        description: 'Number of missions',
    })
    @IsNumber()
    @Expose()
    @Transform(({ obj }) => obj.missionCount ?? 0)
    missionCount!: number;

    @ApiProperty({
        description: 'Total size of files in byte',
    })
    @IsNumber()
    @Expose()
    @Transform(({ obj }) => obj.size ?? 0)
    size!: number;

    @ApiProperty({
        description:
            'Whether the requesting user has starred this project. Always ' +
            'false for requests that are not made on behalf of a user.',
    })
    @IsBoolean()
    @Expose()
    @Transform(({ obj }) => obj.isStarred ?? false)
    isStarred!: boolean;

    @ApiProperty({
        description:
            'Whether the project is public, i.e. every user can read it ' +
            'without being a member of one of its access groups.',
    })
    @IsBoolean()
    @Expose()
    @Transform(({ obj }) => obj.isPublic ?? false)
    isPublic!: boolean;

    @ApiProperty({
        type: () => [MetadataTypeDto],
        description: 'Metadata types every mission of the project must set',
    })
    @ValidateNested()
    @Type(() => MetadataTypeDto)
    @Expose()
    @Transform(({ value, obj }) => toRequiredMetadataTypeDtos(obj, value))
    requiredMetadataTypes!: MetadataTypeDto[];

    @ApiProperty({
        type: () => [MetadataTypeDto],
        description:
            'All metadata fields of the project; `required` marks the ones ' +
            'every mission must set',
    })
    @ValidateNested()
    @Type(() => MetadataTypeDto)
    @Expose()
    @Transform(({ value, obj }) => toAllMetadataTypeDtos(obj, value))
    metadataTypes!: MetadataTypeDto[];

    @ApiProperty({
        type: () => [MetadataTypeDto],
        description: 'Deprecated alias for requiredMetadataTypes.',
        deprecated: true,
    })
    @ValidateNested()
    @Type(() => MetadataTypeDto)
    @Expose()
    @Transform(({ value, obj }) => toRequiredMetadataTypeDtos(obj, value))
    requiredTags!: MetadataTypeDto[];
}
