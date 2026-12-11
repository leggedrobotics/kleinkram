import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsUrl, IsUUID } from 'class-validator';

export class CreateDownloadLinkDto {
    @ApiProperty({
        required: false,
        description:
            'Version of the file the link serves. Defaults to the active version.',
    })
    @IsOptional()
    @IsUUID('4')
    @NormalizeUuid()
    versionUuid?: string;
}

export class DownloadLinkDto {
    @ApiProperty({
        description:
            'Identifies the link; the audit log names it as `linkId` on its events.',
    })
    @IsUUID('4')
    uuid!: string;

    @ApiProperty({
        description:
            'Anyone who has this URL can download the version until the link expires. Every download is written to the audit log of the file.',
    })
    @IsUrl({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        require_tld: false,
    })
    url!: string;

    @ApiProperty({ description: 'When the link stops working.' })
    @IsDate()
    @Type(() => Date)
    expiresAt!: Date;
}
