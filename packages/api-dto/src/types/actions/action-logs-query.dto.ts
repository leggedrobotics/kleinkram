import { PaginatedQueryDto } from '@api-dto/pagination';
import { LogType } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsOptional } from 'class-validator';

export class ActionLogsQueryDto extends PaginatedQueryDto {
    @IsOptional()
    @IsEnum(LogType)
    @ApiProperty({
        required: false,
        enum: LogType,
        description: 'Only return lines the action wrote to this stream.',
    })
    level?: LogType;
}
