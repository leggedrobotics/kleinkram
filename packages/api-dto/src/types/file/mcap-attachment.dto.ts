import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsNumber,
    IsOptional,
    IsString,
    ValidateNested,
} from 'class-validator';

@Expose()
export class McapAttachmentDto {
    @ApiProperty({
        description:
            "Position among the file version's attachments, in file order from 0. Identifies the attachment, since names and times may repeat.",
    })
    @IsNumber()
    @Expose()
    ordinal!: number;

    @ApiProperty({
        description:
            'Name as written in the recording, often a path such as `calibration/cam0.yaml`. May be empty.',
    })
    @IsString()
    @Expose()
    name!: string;

    @ApiProperty({ description: 'Media type as written in the recording.' })
    @IsString()
    @Expose()
    mediaType!: string;

    @ApiProperty({
        description:
            'Byte offset of the attachment record (its opcode) in the file version.',
    })
    @IsString()
    @Expose()
    recordOffset!: string;

    @ApiProperty({
        description: 'Length of the attachment record, opcode to CRC.',
    })
    @IsString()
    @Expose()
    recordLength!: string;

    @ApiProperty({
        description:
            "Byte offset of the attachment's data. Fetch it with `Range: bytes=<dataOffset>-<dataOffset + size - 1>` on the download link of the same version.",
    })
    @IsString()
    @Expose()
    dataOffset!: string;

    @ApiProperty({ description: "Size of the attachment's data in bytes." })
    @IsString()
    @Expose()
    size!: string;

    @ApiPropertyOptional({
        description:
            'Log time in nanoseconds, usually since the Unix epoch. Null when it does not fit a signed 64-bit integer.',
        type: String,
        nullable: true,
    })
    @IsString()
    @IsOptional()
    @Expose()
    logTime!: string | null;

    @ApiPropertyOptional({
        description:
            'Creation time in nanoseconds, null when the recording does not know it.',
        type: String,
        nullable: true,
    })
    @IsString()
    @IsOptional()
    @Expose()
    createTime!: string | null;
}

@Expose()
export class McapAttachmentsDto {
    @ApiProperty({
        description:
            'The file version the attachments and their offsets belong to. Pass it as `versionUuid` when requesting the download link.',
    })
    @IsString()
    @Expose()
    versionUuid!: string;

    @ApiProperty({
        description:
            'False while the attachments of this version have not been indexed yet; `attachments` is then empty and the file has to be read directly.',
    })
    @IsBoolean()
    @Expose()
    indexed!: boolean;

    @ApiPropertyOptional({
        description:
            'Attachments the recording holds that are missing from `attachments`, because its attachment index leaves them out or points to the wrong place, or because the recording holds more than 1,000. Null when none are missing or it is not known.',
        type: Number,
        nullable: true,
    })
    @IsNumber()
    @IsOptional()
    @Expose()
    unindexedCount!: number | null;

    @ApiProperty({ type: [McapAttachmentDto] })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => McapAttachmentDto)
    @Expose()
    attachments!: McapAttachmentDto[];
}
