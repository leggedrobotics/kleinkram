import { MAX_MISSIONS_PER_DELETE } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    ArrayMaxSize,
    ArrayNotEmpty,
    IsArray,
    IsInt,
    IsUUID,
    Min,
} from 'class-validator';

export class DeleteMissionsDto {
    @IsArray()
    @ArrayNotEmpty()
    @ArrayMaxSize(MAX_MISSIONS_PER_DELETE)
    @IsUUID(undefined, { each: true })
    @NormalizeUuid()
    @ApiProperty({
        description: 'UUIDs of the missions to delete',
        type: [String],
        minItems: 1,
        maxItems: MAX_MISSIONS_PER_DELETE,
    })
    missionUUIDs!: string[];

    @IsInt()
    @Min(0)
    @ApiProperty({
        description:
            'The number of files the caller expects in the missions together. If the missions hold a different number of files, nothing is deleted and the request answers 409.',
        minimum: 0,
    })
    expectedFileCount!: number;
}
