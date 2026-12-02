import { CreateMetadataTypeDto } from '@api-dto/metadata/create-metadata-type.dto';
import { IsOptionalStrictBoolean } from '@api-dto/system-settings.dto';
import { AccessGroupRights } from '@kleinkram/shared';
import {
    IsValidName,
    NormalizeUuid,
    normalizeUuid,
} from '@kleinkram/validation';
import { Transform, Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsNotEmpty,
    IsOptional,
    IsString,
    ValidateNested,
} from 'class-validator';

/**
 * `accessGroupUUID` and `userUuid` are the only strings of an entry. With
 * `enableImplicitConversion` class-transformer hands over each entry as an
 * array with these as named properties, so arrays aren't skipped here.
 */
const normalizeUuidValues = (entry: unknown): unknown =>
    entry !== null && typeof entry === 'object'
        ? Object.fromEntries(
              Object.entries(entry).map(([key, value]): [string, unknown] => [
                  key,
                  normalizeUuid(value as unknown),
              ]),
          )
        : entry;

/** Fields shared by creating and updating a project, everything but the name. */
export class ProjectFieldsDto {
    @IsNotEmpty()
    @IsString()
    description!: string;

    @IsOptional()
    @IsBoolean()
    autoConvert?: boolean;

    /** Show the Foxglove preview tab in the project's missions. */
    @IsOptionalStrictBoolean()
    foxglovePreviewEnabled?: boolean;

    /** Run the MCAP recovery action on files that ingestion finds corrupted. */
    @IsOptionalStrictBoolean()
    autoRecoverMcap?: boolean;

    /**
     * Uuids of metadata types of other projects (that the user can read).
     * Each is copied into the new project as a required field.
     */
    @IsArray()
    @IsOptional()
    @NormalizeUuid()
    requiredMetadataTypes?: string[];

    /** Metadata fields to create in the new project. */
    @IsOptional()
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateMetadataTypeDto)
    metadataTypes?: CreateMetadataTypeDto[];

    /**
     * Deprecated alias for `requiredMetadataTypes`. Ignored when
     * `requiredMetadataTypes` is given.
     */
    @IsArray()
    @IsOptional()
    @NormalizeUuid()
    requiredTags?: string[];

    @IsOptional()
    @IsArray()
    @Transform(({ value }: { value: unknown }) =>
        Array.isArray(value)
            ? value.map((entry: unknown) => normalizeUuidValues(entry))
            : value,
    )
    accessGroups?: (
        | { accessGroupUUID: string; rights: AccessGroupRights }
        | { userUuid: string; rights: AccessGroupRights }
    )[];

    @IsOptional()
    @IsArray()
    @NormalizeUuid()
    removedDefaultGroups?: string[];
}

export class CreateProject extends ProjectFieldsDto {
    @IsString()
    @IsNotEmpty()
    @IsValidName('Project name')
    name!: string;
}

/**
 * The name is checked by the server only if it changes, so a project named
 * before the naming rules can still be edited without renaming it.
 */
export class UpdateProject extends ProjectFieldsDto {
    @IsString()
    @IsNotEmpty()
    name!: string;
}
