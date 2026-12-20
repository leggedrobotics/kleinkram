import { PreviewViewers } from '@kleinkram/shared';
import { IsOptionalStrictBoolean } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';

/** Instance-wide settings, readable by every signed-in user. */
export class SystemSettingsDto {
    @ApiProperty({
        description:
            'Whether the Foxglove preview tab is shown in missions. Signed Foxglove links are not affected.',
    })
    @IsBoolean()
    foxglovePreviewEnabled!: boolean;

    @ApiProperty({
        description:
            'The viewers the Preview tab offers. Lichtblick is offered only when `lichtblickUrl` is set.',
        enum: PreviewViewers,
    })
    @IsEnum(PreviewViewers)
    previewViewers!: PreviewViewers;

    @ApiProperty({
        description:
            'Address of the Lichtblick web app the Preview tab embeds, empty if Lichtblick is not available. Set by the operator (`LICHTBLICK_URL`), not changeable through the API.',
        example: 'https://lichtblick.example.com',
    })
    @IsString()
    lichtblickUrl!: string;

    @ApiProperty({
        description:
            'The Docker Hub namespace action images must be in, empty if any image is allowed. Set by the operator (`DOCKER_HUB_NAMESPACE`), not changeable through the API.',
        example: 'rslethz',
    })
    @IsString()
    dockerHubNamespace!: string;
}

/** Changes to the instance-wide settings; omitted fields stay as they are. */
export class UpdateSystemSettingsDto {
    @ApiProperty({ required: false })
    @IsOptionalStrictBoolean()
    foxglovePreviewEnabled?: boolean;

    @ApiProperty({
        required: false,
        enum: PreviewViewers,
    })
    @IsOptional()
    @IsEnum(PreviewViewers)
    previewViewers?: PreviewViewers;
}
