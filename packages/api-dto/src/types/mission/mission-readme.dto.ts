import { README_MAX_LENGTH } from '@kleinkram/shared';
import { NormalizeUuid } from '@kleinkram/validation';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import {
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    MaxLength,
    NotContains,
    ValidateIf,
} from 'class-validator';

export class UpdateMissionReadmeDto {
    @ApiProperty({
        description: 'The README in Markdown',
        maxLength: README_MAX_LENGTH,
    })
    @IsString()
    @IsNotEmpty()
    @MaxLength(README_MAX_LENGTH)
    // a file with NUL characters does not count as text
    @NotContains('\0', { message: 'content must not contain NUL characters' })
    content!: string;

    @ApiPropertyOptional({
        description:
            'The version of the README file the change is based on, null if ' +
            'there was no README. The request is rejected with 409 if another ' +
            'one was saved since. Left out, the README is replaced whatever ' +
            'it contains.',
        type: String,
        nullable: true,
    })
    @IsOptional()
    @ValidateIf((dto: UpdateMissionReadmeDto) => dto.baseVersionUuid !== null)
    @IsUUID()
    @NormalizeUuid()
    baseVersionUuid?: string | null;
}

/** The file and version a saved README ended up as. */
@Expose()
export class MissionReadmeDto {
    @ApiProperty()
    @IsUUID()
    @Expose()
    fileUuid!: string;

    @ApiProperty()
    @IsUUID()
    @Expose()
    versionUuid!: string;

    @ApiProperty()
    @IsString()
    @Expose()
    filename!: string;
}

export class SetMissionReadmeFileDto {
    @ApiProperty({
        description:
            'The Markdown file or PDF of the mission to show as its README, ' +
            'or null to show the file called README.md again',
        type: String,
        nullable: true,
    })
    @ValidateIf((dto: SetMissionReadmeFileDto) => dto.fileUuid !== null)
    @IsUUID()
    @NormalizeUuid()
    fileUuid!: string | null;
}
