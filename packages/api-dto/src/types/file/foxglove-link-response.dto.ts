import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    ArrayNotEmpty,
    IsArray,
    IsUrl,
    IsUUID,
    ValidateNested,
} from 'class-validator';

/** Enough for every file of a large mission, small enough for one request. */
export const MAX_FOXGLOVE_LINK_BATCH_SIZE = 1000;

export class FoxgloveLinkResponseDto {
    @ApiProperty()
    @IsUrl({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        require_tld: false, // Allows 'localhost'
    })
    url!: string;
}

/**
 * Request body of `POST /files/foxglove-links`.
 */
export class FoxgloveLinksDto {
    @ApiProperty({
        description: `UUIDs of the MCAP or bag files to open, at most ${String(MAX_FOXGLOVE_LINK_BATCH_SIZE)}`,
        type: [String],
    })
    @IsArray()
    @ArrayNotEmpty()
    @ArrayMaxSize(MAX_FOXGLOVE_LINK_BATCH_SIZE)
    @IsUUID('all', { each: true })
    @NormalizeUuid()
    fileUuids!: string[];
}

export class FoxgloveFileLinkDto {
    @ApiProperty({ description: 'UUID of the file' })
    @IsUUID()
    fileUuid!: string;

    @ApiProperty({
        description: 'Signed link that opens the file in Foxglove',
    })
    @IsUrl({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        require_tld: false, // Allows 'localhost'
    })
    url!: string;
}

export class FoxgloveLinksResponseDto {
    @ApiProperty({
        description: 'One link per requested file, in the order of the request',
        type: [FoxgloveFileLinkDto],
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => FoxgloveFileLinkDto)
    links!: FoxgloveFileLinkDto[];
}
