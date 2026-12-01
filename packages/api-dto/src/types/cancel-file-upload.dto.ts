import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsString, IsUUID } from 'class-validator';

export class CancelFileUploadDto {
    @ApiProperty()
    @IsArray()
    @IsString({ each: true })
    @NormalizeUuid()
    uuids!: string[];

    @IsUUID()
    @NormalizeUuid()
    missionUuid!: string;
}
