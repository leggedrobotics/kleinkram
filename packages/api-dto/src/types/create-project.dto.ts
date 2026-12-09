import { CreateMetadataTypeDto } from '@api-dto/metadata/create-metadata-type.dto';
import { AccessGroupRights } from '@kleinkram/shared';
import {
    IsOptionalStrictBoolean,
    IsValidName,
    NormalizeUuid,
    normalizeUuid,
} from '@kleinkram/validation';
import { Transform, Type } from 'class-transformer';
import {
    IsArray,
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

/**
 * Fields shared by creating and updating a project, everything but the name
 * and the description.
 */
export class ProjectFieldsDto {
    @IsOptionalStrictBoolean()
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
    /**
     * Who gets access to the new project. `expirationDate` (ISO date-time,
     * in the future) ends an entry's access; null or missing: it does not
     * end. Public access cannot have an end.
     */
    accessGroups?: (
        | {
              accessGroupUUID: string;
              rights: AccessGroupRights;
              expirationDate?: string | null;
          }
        | {
              userUuid: string;
              rights: AccessGroupRights;
              expirationDate?: string | null;
          }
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

    @IsNotEmpty()
    @IsString()
    description!: string;
}

/**
 * Every field is optional: the server changes only the fields the body
 * names. The name is checked by the server only if it changes, so a project
 * named before the naming rules can still be edited without renaming it.
 */
export class UpdateProject extends ProjectFieldsDto {
    @IsOptional()
    @IsString()
    @IsNotEmpty()
    name?: string;

    @IsOptional()
    @IsString()
    @IsNotEmpty()
    description?: string;
}
