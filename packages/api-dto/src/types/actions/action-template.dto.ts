import { UserDto } from '@api-dto/user/user.dto';
import {
    AccessGroupRights,
    AccessGroupType,
    TemplateOwnerKind,
    TemplateVisibility,
} from '@kleinkram/shared';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsBoolean,
    IsDate,
    IsEnum,
    IsNumber,
    IsOptional,
    IsString,
    IsUUID,
    ValidateNested,
} from 'class-validator';

export class TemplateOwnerDto {
    @ApiProperty({ enum: TemplateOwnerKind })
    @IsEnum(TemplateOwnerKind)
    kind!: TemplateOwnerKind;

    @ApiProperty({
        type: String,
        nullable: true,
        description:
            'UUID of the owning access group or project. `null` for a project the requesting user cannot read.',
    })
    @IsOptional()
    @IsUUID()
    uuid!: string | null;

    @ApiProperty({
        type: String,
        nullable: true,
        description:
            'Name of the access group or project. For a primary group, the name of its user. `null` for a project the requesting user cannot read.',
    })
    @IsOptional()
    @IsString()
    name!: string | null;

    @ApiProperty({
        enum: AccessGroupType,
        required: false,
        description:
            'Type of the owning access group. A `PRIMARY` group means the template is personal.',
    })
    @IsOptional()
    @IsEnum(AccessGroupType)
    groupType?: AccessGroupType;
}

export class ActionTemplateDto {
    @ApiProperty()
    @IsUUID()
    uuid!: string;

    @ApiProperty()
    @IsDate()
    createdAt!: Date;

    @ApiProperty()
    @IsString()
    name!: string;

    @ApiProperty()
    @IsString()
    description!: string;

    @ApiProperty()
    @IsBoolean()
    archived!: boolean;

    @ApiProperty({
        description:
            'True for templates Kleinkram manages itself. They are seeded by ' +
            'migration and cannot be edited or deleted.',
    })
    @IsBoolean()
    isSystem!: boolean;

    @ApiProperty()
    @IsString()
    imageName!: string;

    @ApiProperty()
    @IsString()
    command!: string;

    @ApiProperty()
    @IsString()
    entrypoint!: string;

    @ApiProperty()
    @IsEnum(AccessGroupRights)
    accessRights!: AccessGroupRights;

    @ApiProperty()
    @IsNumber()
    gpuMemory!: number;

    @ApiProperty()
    @IsNumber()
    cpuMemory!: number;

    @ApiProperty()
    @IsNumber()
    cpuCores!: number;

    @ApiProperty()
    @IsString()
    version!: string;

    @ApiProperty()
    @IsNumber()
    maxRuntime!: number;

    @ApiProperty({ required: false })
    @IsOptional()
    @ValidateNested()
    @Type(() => UserDto)
    creator?: UserDto | undefined;

    @ApiProperty({
        type: () => TemplateOwnerDto,
        nullable: true,
        description:
            'Who maintains the template: users with Write on the owning project, or members of the owning access group. Without an owner only admins maintain it.',
    })
    @IsOptional()
    @ValidateNested()
    @Type(() => TemplateOwnerDto)
    owner!: TemplateOwnerDto | null;

    @ApiProperty({
        enum: TemplateVisibility,
        description:
            '`EVERYONE`: every signed-in user sees and runs the template. `OWNER`: only users with access to the owning project or members of the owning access group.',
    })
    @IsEnum(TemplateVisibility)
    visibility!: TemplateVisibility;

    @ApiProperty({
        description:
            'Whether the requesting user may save versions, change the owner or visibility, and delete the template.',
    })
    @IsBoolean()
    canEdit!: boolean;

    @ApiProperty()
    @IsNumber()
    executionCount!: number;

    @ApiProperty({
        description:
            'Triggers that run this template. A template in use by a trigger cannot be deleted.',
    })
    @IsNumber()
    triggerCount!: number;
}

/** An owner the requesting user may give a template; it always has a UUID and a name. */
export class TemplateOwnerOptionDto {
    @ApiProperty({ enum: TemplateOwnerKind })
    @IsEnum(TemplateOwnerKind)
    kind!: TemplateOwnerKind;

    @ApiProperty({ description: 'UUID of the access group or project.' })
    @IsUUID()
    uuid!: string;

    @ApiProperty({
        description:
            'Name of the access group or project. For a primary group, the name of its user.',
    })
    @IsString()
    name!: string;

    @ApiProperty({
        enum: AccessGroupType,
        required: false,
        description:
            'Type of the access group. A `PRIMARY` group means the template is personal.',
    })
    @IsOptional()
    @IsEnum(AccessGroupType)
    groupType?: AccessGroupType;
}

export class TemplateOwnerOptionsDto {
    @ApiProperty({
        type: () => [TemplateOwnerOptionDto],
        description:
            'Owners the requesting user may give a template: the access groups they are a member of and the projects they have Write on. Your primary group comes first.',
    })
    @ValidateNested({ each: true })
    @Type(() => TemplateOwnerOptionDto)
    owners!: TemplateOwnerOptionDto[];
}
