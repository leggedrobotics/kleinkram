import { TriggerType } from '@kleinkram/shared';
import { IsValidName, NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsEnum,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';
import type { TriggerConfig } from './action-trigger.dto';

export class CreateActionTriggerDto {
    @ApiProperty()
    @IsString()
    @IsValidName('Trigger name')
    name!: string;

    @ApiProperty()
    @IsString()
    description!: string;

    @ApiProperty()
    @IsUUID()
    @NormalizeUuid()
    templateUuid!: string;

    @ApiProperty()
    @IsUUID()
    @NormalizeUuid()
    missionUuid!: string;

    @ApiProperty({ enum: TriggerType })
    @IsEnum(TriggerType)
    type!: TriggerType;

    @ApiProperty()
    @IsObject()
    config!: TriggerConfig;

    @ApiProperty({ required: false })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    uuid?: string;
}
