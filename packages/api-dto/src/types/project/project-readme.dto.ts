import { UserDto } from '@api-dto/user/user.dto';
import { PROJECT_README_MAX_LENGTH } from '@kleinkram/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose, Type } from 'class-transformer';
import {
    IsDate,
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    MaxLength,
    Min,
    NotContains,
    ValidateNested,
} from 'class-validator';

/** The README of a project. Every field is null or 0 if it has none. */
@Expose()
export class ProjectReadmeDto {
    @ApiProperty({
        description: 'The README in Markdown, null if the project has none',
        type: String,
        nullable: true,
    })
    @IsOptional()
    @IsString()
    @Expose()
    content!: string | null;

    @ApiProperty({
        description:
            'Goes up with every save, 0 if the project has no README. Pass it ' +
            'as `baseVersion` when saving a change to this text.',
    })
    @IsInt()
    @Expose()
    version!: number;

    @ApiProperty({ nullable: true, type: Date })
    @IsOptional()
    @IsDate()
    @Expose()
    updatedAt!: Date | null;

    @ApiProperty({ nullable: true, type: () => UserDto })
    @IsOptional()
    @ValidateNested()
    @Type(() => UserDto)
    @Expose()
    updatedBy!: UserDto | null;
}

export class UpdateProjectReadmeDto {
    @ApiProperty({
        description: 'The README in Markdown',
        maxLength: PROJECT_README_MAX_LENGTH,
    })
    @IsString()
    @IsNotEmpty()
    @MaxLength(PROJECT_README_MAX_LENGTH)
    // Postgres cannot store it
    @NotContains('\0', { message: 'content must not contain NUL characters' })
    content!: string;

    @ApiPropertyOptional({
        description:
            'The version the change is based on, 0 for a first README. The ' +
            'request is rejected with 409 if another one was saved since. ' +
            'Left out, the README is replaced whatever it contains.',
    })
    @IsOptional()
    @IsInt()
    @Min(0)
    baseVersion?: number;
}
