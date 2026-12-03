import { IsStrictBoolean } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';

export class SetAccessGroupUserPermissionsDto {
    @IsStrictBoolean()
    @ApiProperty({
        description:
            'Whether the user can edit the group (Owner=true, Member=false).',
        type: Boolean,
        example: true,
    })
    canEditGroup!: boolean;
}
