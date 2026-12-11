import { AccessGroupRights, TemplateVisibility } from '@kleinkram/shared';
import {
    IsDockerImage,
    IsValidName,
    NormalizeUuid,
} from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsEnum,
    IsNotEmpty,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
} from 'class-validator';

/**
 * Everything a template version consists of, except its name. The name is
 * checked differently when creating a template and when adding a version.
 */
export class TemplateFieldsDto {
    @IsString()
    @IsNotEmpty()
    description!: string;

    @IsString()
    @IsOptional()
    command?: string;

    @IsString()
    @IsNotEmpty()
    @IsDockerImage()
    dockerImage!: string;

    @IsNumber()
    cpuCores!: number;

    @IsNumber()
    cpuMemory!: number;

    @IsNumber()
    gpuMemory!: number;

    @IsNumber()
    maxRuntime!: number;

    @IsString()
    @IsOptional()
    entrypoint?: string;

    @IsEnum(AccessGroupRights)
    accessRights!: AccessGroupRights;
}

export class CreateTemplateDto extends TemplateFieldsDto {
    // a new name follows the naming rules (`name.validation.ts`)
    @IsString()
    @IsNotEmpty()
    @IsValidName('Template name')
    name!: string;

    @ApiProperty({
        required: false,
        description:
            'Access group that owns the template; you must be a member. Without an owner the template is yours alone (your primary access group).',
    })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    ownerGroupUuid?: string;

    @ApiProperty({
        required: false,
        description:
            'Project that owns the template; you need Write on it. Set at most one of `ownerGroupUuid` and `ownerProjectUuid`.',
    })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    ownerProjectUuid?: string;

    @ApiProperty({
        enum: TemplateVisibility,
        required: false,
        description: 'Who sees and runs the template. Defaults to `OWNER`.',
    })
    @IsOptional()
    @IsEnum(TemplateVisibility)
    visibility?: TemplateVisibility;
}

/** The new owner of a template: an access group or a project, not both. */
export class ChangeTemplateOwnerDto {
    @ApiProperty({
        required: false,
        description:
            'Access group that owns the template. Its members maintain it.',
    })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    ownerGroupUuid?: string;

    @ApiProperty({
        required: false,
        description:
            'Project that owns the template. Users with Write on it maintain it.',
    })
    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    ownerProjectUuid?: string;
}

export class ChangeTemplateVisibilityDto {
    @ApiProperty({ enum: TemplateVisibility })
    @IsEnum(TemplateVisibility)
    visibility!: TemplateVisibility;
}
