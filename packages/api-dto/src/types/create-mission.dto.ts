import { IsAtLeastOnePresent } from '@api-dto/metadata/update-mission-metadata.dto';
import {
    IsOptionalStrictBoolean,
    IsValidName,
    NormalizeUuid,
    NormalizeUuidKeys,
} from '@kleinkram/validation';
import {
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

@IsAtLeastOnePresent(['metadata', 'tags'])
export class CreateMission {
    @IsString()
    @IsNotEmpty()
    @IsValidName('Mission name')
    name!: string;

    @IsUUID()
    @NormalizeUuid()
    projectUUID!: string;

    /** Metadata type uuid to value. */
    @IsOptional()
    @IsObject()
    @NormalizeUuidKeys()
    metadata?: Record<string, string>;

    /** Deprecated alias for `metadata`. Ignored when `metadata` is given. */
    @IsOptional()
    @IsObject()
    @NormalizeUuidKeys()
    tags?: Record<string, string>;

    /** Create the mission even if required metadata is missing. */
    @IsOptionalStrictBoolean()
    ignoreMissingMetadata?: boolean;

    /**
     * Deprecated alias for `ignoreMissingMetadata`. Ignored when
     * `ignoreMissingMetadata` is given.
     */
    @IsOptionalStrictBoolean()
    ignoreTags?: boolean;
}

export class UpdateMissionNameDto {
    @IsString()
    @IsNotEmpty()
    @IsValidName('Mission name')
    name!: string;
}
