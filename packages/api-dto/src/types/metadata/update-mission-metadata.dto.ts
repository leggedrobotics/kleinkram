import { NormalizeUuidKeys } from '@kleinkram/validation';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsBoolean,
    IsObject,
    IsOptional,
    registerDecorator,
    ValidationArguments,
} from 'class-validator';

export function IsAtLeastOnePresent(
    fields: string[],
): (target: new (...args: unknown[]) => unknown) => void {
    return function (target: new (...args: unknown[]) => unknown) {
        registerDecorator({
            name: 'isAtLeastOnePresent',
            target: target,
            propertyName: '',
            constraints: [fields],
            validator: {
                validate(_value: unknown, args: ValidationArguments) {
                    const [relatedFields] = args.constraints as [string[]];
                    const object = args.object as
                        Record<string, unknown> | undefined;
                    return relatedFields.some(
                        (field) =>
                            object?.[field] !== undefined &&
                            object[field] !== null,
                    );
                },
                defaultMessage(args: ValidationArguments) {
                    const [relatedFields] = args.constraints as [string[]];
                    return `At least one of the following fields must be present: ${relatedFields.join(', ')}`;
                },
            },
        });
    };
}

@IsAtLeastOnePresent(['metadata', 'tags'])
export class UpdateMissionMetadataRequestDto {
    @ApiProperty({
        description: 'Metadata key-value pairs',
        required: false,
        type: Object,
    })
    @IsOptional()
    @IsObject()
    @NormalizeUuidKeys()
    metadata?: Record<string, string>;

    @ApiProperty({
        description:
            'Deprecated alias for metadata. Ignored when metadata is given.',
        deprecated: true,
        required: false,
        type: Object,
    })
    @IsOptional()
    @IsObject()
    @NormalizeUuidKeys()
    tags?: Record<string, string>;
}

export class UpdateMissionMetadataDto {
    @ApiProperty({
        description: 'Indicates the operation was successful',
        example: true,
        type: Boolean,
    })
    @IsBoolean()
    success!: boolean;
}
