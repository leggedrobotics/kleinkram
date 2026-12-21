import { IsOptionalStrictBoolean } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, Min } from 'class-validator';

/** Body of `POST /users/:uuid/sessions/revoke` and `POST /users/me/sessions/revoke-others`. */
export class SignOutUserDto {
    @ApiProperty({
        required: false,
        default: false,
        description:
            'Also revoke every active personal API key (`kkp_…`) of the user. Keys of actions are not affected.',
    })
    @IsOptionalStrictBoolean()
    revokeApiKeys?: boolean;
}

export class SignedOutDto {
    @ApiProperty({ example: true, type: Boolean })
    @IsBoolean()
    success!: boolean;

    @ApiProperty({ description: 'How many sessions ended' })
    @IsInt()
    @Min(0)
    sessionCount!: number;

    @ApiProperty({
        description:
            'How many personal API keys were revoked; 0 unless `revokeApiKeys` was set',
    })
    @IsInt()
    @Min(0)
    apiKeyCount!: number;
}
