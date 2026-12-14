import { AuthEventType, SignInFailureReason } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsDate,
    IsEnum,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

/** One sign-in, sign-out or CLI login of the current user's account. */
export class SignInEventDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty({ enum: AuthEventType })
    @IsEnum(AuthEventType)
    type!: AuthEventType;

    @ApiProperty()
    @IsDate()
    @Type(() => Date)
    createdAt!: Date;

    @ApiProperty({
        required: false,
        description:
            'How the sign-in happened: `google`, `github`, `fake-oauth` or `device-authorization` (`klein login` with a code)',
    })
    @IsOptional()
    @IsString()
    method?: string | undefined;

    @ApiProperty({
        required: false,
        description:
            'Browser and platform (e.g. `Firefox on Linux`), or the host name of a CLI',
    })
    @IsOptional()
    @IsString()
    device?: string | undefined;

    @ApiProperty({
        required: false,
        description:
            'Client address. Empty when another user, such as an admin, did it. Behind a reverse proxy, the API sees the real address only if `TRUST_PROXY` names that proxy.',
    })
    @IsOptional()
    @IsString()
    ip?: string | undefined;

    @ApiProperty({
        required: false,
        enum: SignInFailureReason,
        description: 'Why a sign-in was refused',
    })
    @IsOptional()
    @IsEnum(SignInFailureReason)
    reason?: SignInFailureReason | undefined;

    @ApiProperty({
        description:
            'Whether the account had signed in during the last 90 days, but never from this device',
    })
    @IsBoolean()
    newDevice!: boolean;

    @ApiProperty({
        description:
            'Whether someone else or Kleinkram did it: an admin who signed the account out, a refused sign-in, or a session Kleinkram ended because its refresh token was used twice',
    })
    @IsBoolean()
    byOtherUser!: boolean;
}

export class SignInEventsDto {
    @ApiProperty({ type: [SignInEventDto], description: 'Newest first' })
    @ValidateNested({ each: true })
    @Type(() => SignInEventDto)
    events!: SignInEventDto[];
}
