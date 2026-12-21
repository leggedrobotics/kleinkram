import { FoxgloveFileLinkDto } from '@kleinkram/api-dto';
import { FileAuditService } from '@kleinkram/backend-common/audit/file-audit.service';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import { FileEventType, FileType } from '@kleinkram/shared';
import {
    BadRequestException,
    GoneException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'node:crypto';
import { In, Repository } from 'typeorm';
import logger from '../logger';
import { signingKey } from './signing-keys';

const FOXGLOVE_TYPES = new Set([FileType.MCAP, FileType.BAG]);
const FOXGLOVE_EXTENSIONS = ['.mcap', '.bag'];

const assertOpensInFoxglove = (file: FileEntity): void => {
    if (!FOXGLOVE_TYPES.has(file.type)) {
        throw new BadRequestException(
            `Foxglove opens only MCAP and bag files: ${file.filename}`,
        );
    }
    // the link ends in the filename, which Foxglove reads the format from
    if (
        !FOXGLOVE_EXTENSIONS.some((extension) =>
            file.filename.toLowerCase().endsWith(extension),
        )
    ) {
        throw new BadRequestException(
            `Foxglove opens only files ending in .mcap or .bag: ${file.filename}`,
        );
    }
};

/**
 * Service for generating and resolving Foxglove file URLs.
 *
 * These URLs allow temporary access to files for Foxglove Studio.
 * We cannot use the default presigned URLs directly because Foxglove
 * requires a specific URL format ending with `../filename.{bag|mcap}`.
 *
 */
@Injectable()
export class FoxgloveService {
    private readonly LINK_KEY = signingKey('foxglove-link');
    private readonly BASE_URL = environment.BACKEND_URL;

    constructor(
        @InjectRepository(FileEntity)
        private fileRepository: Repository<FileEntity>,
        @Inject('DataStorageBucket')
        private readonly dataStorage: IStorageBucket,
        private readonly auditService: FileAuditService,
    ) {}

    async generateFoxgloveUrl(uuid: string, user: UserEntity): Promise<string> {
        const [link] = await this.generateFoxgloveLinks([uuid], user);
        return link.url;
    }

    /**
     * One signed link per file, in the order of the uuids, valid for 4
     * hours.
     */
    async generateFoxgloveLinks(
        uuids: string[],
        user: UserEntity,
    ): Promise<FoxgloveFileLinkDto[]> {
        logger.debug(
            `Generating Foxglove URLs for ${String(uuids.length)} files`,
        );
        const files = await this.fileRepository.find({
            where: { uuid: In(uuids) },
            relations: { mission: true },
        });
        const byUuid = new Map(files.map((file) => [file.uuid, file]));
        const requested = uuids.map((uuid) => {
            const file = byUuid.get(uuid);
            if (!file) throw new NotFoundException(`File ${uuid} not found`);
            assertOpensInFoxglove(file);
            return file;
        });

        await this.auditService.logFiles(
            FileEventType.FOXGLOVE_URL_GENERATED,
            files,
            { actor: user },
            true,
        );

        return requested.map((file) => ({
            fileUuid: file.uuid,
            url: this.generateSignedUrl(file.uuid, file.filename, user.uuid),
        }));
    }

    async resolveRedirectUrl(
        uuid: string,
        expires: number,
        signature: string,
        userUuid: string,
    ): Promise<string> {
        if (Date.now() > expires) throw new BadRequestException('Link expired');

        const file = await this.fileRepository.findOneOrFail({
            where: { uuid },
        });
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const dataToSign = `${uuid}:${file.filename}:${expires}:${userUuid}`;
        const expected = Buffer.from(this.generateSignature(dataToSign));
        // a query parameter can be missing or repeated (an array)
        const given = Buffer.from(
            typeof signature === 'string' ? signature : '',
        );
        if (
            expected.length !== given.length ||
            !crypto.timingSafeEqual(expected, given)
        )
            throw new BadRequestException('Invalid signature');

        const linkUser = await this.fileRepository.manager.findOne(UserEntity, {
            where: { uuid: userUuid },
            select: { uuid: true, disabledAt: true },
        });
        if (linkUser?.disabledAt)
            throw new GoneException(
                'This link was created by a user who is disabled',
            );

        return await this.dataStorage.getPresignedDownloadUrl(
            file.storageUuid,
            3600,
        );
    }

    private generateSignature(data: string): string {
        return crypto
            .createHmac('sha256', this.LINK_KEY)
            .update(data)
            .digest('hex');
    }

    private generateSignedUrl(
        fileUuid: string,
        filename: string,
        userUuid: string,
    ): string {
        const expires = Date.now() + 4 * 60 * 60 * 1000;
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const dataToSign = `${fileUuid}:${filename}:${expires}:${userUuid}`;
        const signature = this.generateSignature(dataToSign);
        const cleanFilename = filename.replaceAll(/[^a-zA-Z0-9.-]/g, '_');
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        return `${this.BASE_URL}/integrations/foxglove/${fileUuid}/${cleanFilename}?expires=${expires}&signature=${signature}&u=${userUuid}`;
    }
}
