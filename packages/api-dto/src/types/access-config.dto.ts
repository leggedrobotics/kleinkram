import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsInt,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export class AccessConfigGroupDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty({ description: 'The name in the config file' })
    @IsString()
    name!: string;

    @ApiProperty({
        description:
            'Rights the group gets on new projects (`AccessGroupRights`)',
    })
    @IsInt()
    rights!: number;
}

export class AccessConfigDomainDto {
    @ApiProperty({ example: 'leggedrobotics.com' })
    @IsString()
    domain!: string;

    @ApiProperty({
        type: [String],
        description:
            'UUIDs of the affiliation groups users of this domain join',
    })
    @IsUUID('all', { each: true })
    groupUuids!: string[];

    @ApiProperty({
        required: false,
        example: 'leggedrobotics.com',
        description:
            'If set, only Google logins of accounts managed by the Google Workspace organization with this primary domain match (`google_hosted_domain`)',
    })
    @IsOptional()
    @IsString()
    googleHostedDomain?: string;
}

/** The access group config the API read at start-up, for admins. */
export class AccessConfigDto {
    @ApiProperty({
        description: 'Where the API read the file (`ACCESS_CONFIG_PATH`)',
    })
    @IsString()
    path!: string;

    @ApiProperty({
        description:
            'Whether users outside the listed domains can sign in (`allow_external_users`)',
    })
    @IsBoolean()
    allowExternalUsers!: boolean;

    @ApiProperty({ type: [AccessConfigDomainDto] })
    @ValidateNested({ each: true })
    @Type(() => AccessConfigDomainDto)
    domains!: AccessConfigDomainDto[];

    @ApiProperty({ type: [AccessConfigGroupDto] })
    @ValidateNested({ each: true })
    @Type(() => AccessConfigGroupDto)
    groups!: AccessConfigGroupDto[];

    @ApiProperty({ description: 'The config as JSON, formatted' })
    @IsString()
    json!: string;
}
