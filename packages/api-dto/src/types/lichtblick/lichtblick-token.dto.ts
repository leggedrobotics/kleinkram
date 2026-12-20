import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsString, IsUUID } from 'class-validator';

/** Request body of `POST /lichtblick/token`. */
export class LichtblickTokenRequestDto {
    @ApiProperty({ description: 'UUID of the mission the preview shows' })
    @IsUUID()
    @NormalizeUuid()
    missionUuid!: string;
}

export class LichtblickTokenDto {
    @ApiProperty({
        description:
            'Token the embedded Lichtblick sends to the layout API as `Authorization: Bearer`. It is valid for the layouts of one project only.',
    })
    @IsString()
    token!: string;

    @ApiProperty({
        description:
            "Seconds the token stays valid from now; request a new one before. Rights are checked on every request, so a token never grants more than the user's current rights.",
    })
    @IsInt()
    expiresIn!: number;

    @ApiProperty({
        description:
            "UUID of the mission's project; Lichtblick's `workspace` parameter",
    })
    @IsUUID()
    workspace!: string;
}
