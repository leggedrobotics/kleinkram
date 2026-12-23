import { IsOptionalStrictBoolean } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsString } from 'class-validator';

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
            'The Docker Hub namespace action images must be in, empty if any image is allowed. Set by the operator (`DOCKER_HUB_NAMESPACE`), not changeable through the API.',
        example: 'rslethz',
    })
    @IsString()
    dockerHubNamespace!: string;

    @ApiProperty({
        description:
            'Whether files and folders can be imported from Google Drive. Set by the operator (`GOOGLE_DRIVE_IMPORT_ENABLED`), not changeable through the API.',
    })
    @IsBoolean()
    googleDriveImportEnabled!: boolean;
}

/** Changes to the instance-wide settings; omitted fields stay as they are. */
export class UpdateSystemSettingsDto {
    @ApiProperty({ required: false })
    @IsOptionalStrictBoolean()
    foxglovePreviewEnabled?: boolean;
}
