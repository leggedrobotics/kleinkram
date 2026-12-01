import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class SubmitActionDto {
    @IsUUID()
    @ApiProperty()
    @NormalizeUuid()
    missionUUID!: string;

    @IsUUID()
    @ApiProperty()
    @NormalizeUuid()
    templateUUID!: string;
}

export class ActionSubmitResponseDto {
    @ApiProperty()
    @IsUUID()
    actionUUID!: string;
}
