import { IsNoValidUUID, NormalizeUuid } from '@kleinkram/validation';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsString, IsUUID } from 'class-validator';

export class UpdateFile {
    @IsUUID()
    @NormalizeUuid()
    uuid!: string;

    /**
     * Checked against the file naming rules by the server only if it changes,
     * so a file named before the rules can still be edited without renaming it.
     */
    @IsNoValidUUID() @IsString() filename!: string;

    @IsOptional()
    @IsUUID()
    @NormalizeUuid()
    missionUuid?: string;

    /**
     * @deprecated The server ignores it: the recording time of a file is read
     * from its data. Older clients still send it.
     */
    @IsOptional()
    @IsDate()
    @Type(() => Date)
    date?: Date;

    @IsOptional()
    @IsUUID('all', { each: true })
    @NormalizeUuid()
    categories!: string[];
}
