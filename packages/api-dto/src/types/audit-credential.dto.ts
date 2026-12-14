import { AuditCredentialKind } from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsEnum,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

/** The personal API key an audit log event was made with. */
export class AuditCredentialApiKeyDto {
    @ApiProperty({
        nullable: true,
        type: String,
        description: 'Null once the key is deleted together with its owner',
    })
    @IsOptional()
    @IsUUID()
    uuid!: string | null;

    @ApiProperty({
        description: 'The name of the key when the event was written',
    })
    @IsString()
    name!: string;
}

/** What the request behind an audit log event authenticated with. */
export class AuditCredentialDto {
    @ApiProperty({
        enum: AuditCredentialKind,
        description:
            'Web app or CLI sign-in, personal API key, action key, or `SYSTEM` for Kleinkram itself (worker, triggers, scheduled jobs)',
    })
    @IsEnum(AuditCredentialKind)
    kind!: AuditCredentialKind;

    @ApiProperty({
        nullable: true,
        type: AuditCredentialApiKeyDto,
        description: 'The personal API key, for `PERSONAL_API_KEY`',
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => AuditCredentialApiKeyDto)
    apiKey!: AuditCredentialApiKeyDto | null;
}
