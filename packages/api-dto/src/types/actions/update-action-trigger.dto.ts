import { TriggerType } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
    IsEnum,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';
import type { TriggerConfig } from './action-trigger.dto';

export class UpdateActionTriggerDto {
    /**
     * A changed name follows the naming rules, see `TriggerService.update`;
     * triggers created before the rules keep their name when other fields change.
     */
    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    name?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    description?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    templateUuid?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    missionUuid?: string;

    @ApiPropertyOptional({ enum: TriggerType })
    @IsOptional()
    @IsEnum(TriggerType)
    type?: TriggerType;

    @ApiPropertyOptional()
    @IsOptional()
    @IsObject()
    config?: TriggerConfig;
}
