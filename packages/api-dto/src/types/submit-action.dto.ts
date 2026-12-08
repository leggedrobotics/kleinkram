import { ActionState } from '@kleinkram/shared';
import {
    IsSkip,
    IsTake,
    NormalizeUuid,
    TransformToBoolean,
} from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsEnum,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

/**
 * Older clients and saved scripts may still filter by this spelling
 * (https://github.com/leggedrobotics/kleinkram/issues/2738).
 */
const LEGACY_CANCELED_ACTION_STATE = 'CANCELLED';

export class SubmitActionMulti {
    @IsString({ each: true })
    @NormalizeUuid()
    missionUUIDs!: string[];

    @IsUUID()
    @NormalizeUuid()
    templateUUID!: string;
}

export class ActionQuery {
    @ApiProperty()
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    missionUuid?: string | undefined;

    @ApiProperty()
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    projectUuid?: string | undefined;

    @ApiProperty()
    @IsOptional()
    @IsSkip()
    @Type(() => Number)
    skip?: number | undefined;

    @ApiProperty()
    @IsOptional()
    @IsTake()
    @Type(() => Number)
    take?: number | undefined;

    @ApiProperty()
    @IsOptional()
    @IsString()
    sortBy?: string | undefined;

    @ApiProperty()
    @IsOptional()
    @IsString()
    sortDirection?: string | undefined;

    @ApiProperty()
    @IsOptional()
    @IsString()
    search?: string | undefined;

    @ApiProperty()
    @IsOptional()
    @TransformToBoolean()
    @IsBoolean()
    exactMatch?: boolean | undefined;

    @ApiProperty({ enum: ActionState, isArray: true, required: false })
    @IsOptional()
    // `?states=DONE` arrives as a string, `?states=DONE&states=FAILED` and
    // `?states[]=DONE` as an array: accept both, and split `DONE,FAILED`
    @Transform(({ value }: { value: unknown }) => {
        const states =
            typeof value === 'string'
                ? value
                      .split(',')
                      .map((state) => state.trim())
                      .filter((state) => state !== '')
                : value;
        return Array.isArray(states)
            ? states.map((state: unknown) =>
                  state === LEGACY_CANCELED_ACTION_STATE
                      ? ActionState.CANCELED
                      : state,
              )
            : states;
    })
    @IsArray()
    @IsEnum(ActionState, {
        each: true,
        message: `states must be one or more of ${Object.values(ActionState).join(', ')}`,
    })
    states?: ActionState[] | undefined;

    @ApiProperty()
    @IsOptional()
    @IsString()
    templateName?: string | undefined;
}
