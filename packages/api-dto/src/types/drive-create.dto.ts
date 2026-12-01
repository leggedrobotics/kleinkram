import { NormalizeUuid } from '@kleinkram/validation';
import { IsUrl, IsUUID } from 'class-validator';

export class DriveCreate {
    @IsUUID()
    @NormalizeUuid()
    missionUUID!: string;

    @IsUrl()
    driveURL!: string;
}
