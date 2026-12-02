import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class SubmitActionDto {
    @IsUUID()
    @ApiProperty()
    @NormalizeUuid()
    missionUUID!: string;

    @IsUUID()
    @ApiProperty()
    @NormalizeUuid()
    templateUUID!: string;

    @IsOptional()
    @IsUUID()
    @ApiProperty({
        required: false,
        description:
            'File of the mission the action works on, passed to the container as KLEINKRAM_FILE_UUID',
    })
    @NormalizeUuid()
    fileUUID?: string;
}

export class ActionSubmitResponseDto {
    @ApiProperty()
    @IsUUID()
    actionUUID!: string;
}
