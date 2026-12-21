import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsNumber, IsOptional, IsString } from 'class-validator';

/** The JSON body of every error response the API sends. */
export class ErrorResponseDto {
    @ApiProperty({
        description: 'The HTTP status code of the response.',
        example: 404,
    })
    @IsNumber()
    statusCode!: number;

    @ApiProperty({
        description: 'What went wrong, written to be shown to the user.',
        example: 'Mission not found',
    })
    @IsString()
    message!: string;

    @ApiPropertyOptional({
        description:
            'The ID of the request, the same value as the `X-Request-Id` ' +
            'response header: 32 lowercase hexadecimal characters. Quote it ' +
            'when reporting a problem; operators find the request in the ' +
            'logs and traces under this ID (`trace_id`).',
        example: '4bf92f3577b34da6a3ce929d0e0e4736',
    })
    @IsOptional()
    @IsString()
    requestId?: string;

    @ApiPropertyOptional({
        description:
            'One entry per invalid field or file, for validation errors ' +
            'that concern more than one value (e.g. metadata values or ' +
            'files that already exist in an upload).',
        type: 'array',
        items: {},
    })
    @IsOptional()
    @IsArray()
    errors?: unknown[];
}
