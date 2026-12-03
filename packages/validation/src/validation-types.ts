import { Type } from 'class-transformer';
import {
    ArrayNotEmpty,
    IsArray,
    IsEnum,
    IsNotEmpty,
    IsNumber,
    IsString,
    IsUUID,
} from 'class-validator';

export class UUIDValidate {
    @IsUUID()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value: any;
}

export class StringValidate {
    @IsString()
    @IsNotEmpty()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value: any;
}

import { FileSource } from '@kleinkram/shared';

export class OptionalStringValidate {
    @IsString()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    value: any;
}

export class SourceValidate {
    @IsEnum(FileSource)
    value!: FileSource;
}

export class UUIDArrayValidate {
    @IsArray()
    @ArrayNotEmpty()
    @IsUUID(undefined, { each: true })
    value!: string[];
}

export class DateStringValidate {
    @IsNotEmpty()
    @Type(() => Date)
    value!: Date;
}

export class NumberValidate {
    @IsNumber()
    @IsNotEmpty()
    @Type(() => Number)
    value!: number;
}
