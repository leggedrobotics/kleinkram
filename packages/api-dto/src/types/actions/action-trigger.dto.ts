import { TriggerEvent, TriggerType } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsDate,
    IsEnum,
    IsObject,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

export type WebhookConfig = Record<string, unknown>;

export interface TimeConfig {
    cron: string;
}

export interface FileConfig {
    patterns: string[];
    event?: TriggerEvent[];
}

export interface CorruptedFileConfig {
    patterns?: string[];
}

export type TriggerConfig =
    WebhookConfig | TimeConfig | FileConfig | CorruptedFileConfig;

export class ActionTriggerDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty()
    @IsString()
    description!: string;

    @ApiProperty()
    @IsUUID()
    templateUuid!: string;

    @ApiProperty({ required: false })
    @IsString()
    @IsOptional()
    templateName?: string | null;

    @ApiProperty({ required: false, nullable: true })
    @IsUUID()
    @IsOptional()
    missionUuid?: string | null;

    @ApiProperty({ required: false, nullable: true })
    @IsUUID()
    @IsOptional()
    projectUuid?: string | null;

    @ApiProperty({ enum: TriggerType })
    @IsEnum(TriggerType)
    type!: TriggerType;

    @ApiProperty()
    @IsObject()
    config!: TriggerConfig;

    @ApiProperty()
    @IsUUID()
    creatorUuid!: string;

    @ApiProperty({ required: false })
    @IsString()
    @IsOptional()
    creatorName?: string | null;

    @ApiProperty()
    @IsDate()
    createdAt!: Date;

    @ApiProperty()
    @IsDate()
    updatedAt!: Date;
}
