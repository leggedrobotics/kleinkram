import { MAX_TAKE } from '@api-dto/pagination';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Query of `GET /triggers`. Without `take` the endpoint returns every trigger,
 * which is what clients that predate paging expect.
 */
export class ActionTriggerQueryDto {
    @IsOptional()
    @IsString()
    @ApiProperty({
        required: false,
        description: 'Only list the triggers of this mission.',
    })
    missionUuid?: string;

    // Postgres' OFFSET is a bigint; larger values fail the query with a 500
    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(Number.MAX_SAFE_INTEGER)
    @Type(() => Number)
    @ApiProperty({
        required: false,
        description: 'Number of triggers to skip, newest first.',
    })
    skip?: number;

    @IsOptional()
    @IsInt()
    @Min(0)
    @Max(MAX_TAKE)
    @Type(() => Number)
    @ApiProperty({
        required: false,
        description:
            'Maximum number of triggers to return, newest first. Without it, all triggers are returned. The `X-Total-Count` response header holds the number of matching triggers.',
    })
    take?: number;
}
