import { Paginated } from '@api-dto/pagination';
import { IsSkip, IsTake } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export class AccessCredentialsDto {
    @ApiProperty()
    @IsString()
    accessKey!: string;

    @ApiProperty()
    @IsString()
    secretKey!: string;

    @ApiProperty()
    @IsString()
    @IsOptional()
    sessionToken?: string;

    @ApiProperty({
        description:
            'Region of the storage, to sign the upload requests for. ' +
            'When absent, use us-east-1.',
        required: false,
    })
    @IsString()
    @IsOptional()
    region?: string;

    @ApiProperty({
        description:
            'The credentials can only create the object: send ' +
            '`If-None-Match: *` with the request that writes it (PutObject, ' +
            'or CompleteMultipartUpload of a multipart upload).',
        required: false,
    })
    @IsBoolean()
    @IsOptional()
    createOnly?: boolean;
}

export class TemporaryFileAccessDto {
    @ApiProperty()
    @IsString()
    @IsOptional()
    bucket!: string | null;

    @ApiProperty({
        description:
            'Id of the upload: the storage key to upload to, and the id to ' +
            'confirm or cancel the upload with. Not the uuid of the file.',
    })
    @IsUUID()
    @IsOptional()
    fileUUID!: string | null;

    @ApiProperty({
        description:
            'Storage key to upload to. When absent, upload to `fileUUID`.',
        required: false,
    })
    @IsString()
    @IsOptional()
    objectKey?: string | null;

    @ApiProperty()
    @IsString()
    fileName!: string;

    @ApiProperty()
    @ValidateNested()
    @Type(() => AccessCredentialsDto)
    @IsOptional()
    accessCredentials!: AccessCredentialsDto | null;

    @ApiProperty()
    @IsString()
    @IsOptional()
    error?: string | null;
}

export class TemporaryFileAccessesDto implements Paginated<TemporaryFileAccessDto> {
    @ApiProperty({
        type: () => [TemporaryFileAccessDto],
        description: 'List of temporary file accesses',
    })
    @ValidateNested({ each: true })
    @Type(() => TemporaryFileAccessDto)
    data!: TemporaryFileAccessDto[];

    @ApiProperty()
    @IsNumber()
    count!: number;

    @ApiProperty()
    @IsSkip()
    skip!: number;

    @ApiProperty()
    @IsTake()
    take!: number;
}

export class FileExistsResponseDto {
    @ApiProperty()
    @IsBoolean()
    exists!: boolean;

    @ApiProperty()
    @IsUUID()
    uuid!: string;
}
