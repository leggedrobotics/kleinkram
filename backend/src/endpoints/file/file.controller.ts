import {
    ApiAcceptedResponse,
    ApiCreatedResponse,
    ApiOkResponse,
    OutputDto,
} from '@/decorators';
import { recordDownloadedVersion } from '@/routing/middlewares/audit-logger-middleware.service';
import { DownloadLinkService } from '@/services/download-link.service';
import { FileLifecycleService } from '@/services/file-lifecycle.service';
import { FileQueryService } from '@/services/file-query.service';
import { FileStorageService } from '@/services/file-storage.service';
import { FileVersionService } from '@/services/file-version.service';
import { QueueService } from '@/services/queue.service';
import { StorageInsightsService } from '@/services/storage-insights.service';
import {
    QueryBoolean,
    QueryDate,
    QueryOptionalString,
    QueryOptionalUUID,
    QuerySkip,
    QueryString,
    QueryTake,
    QueryUUID,
} from '@/validation/query-decorators';
import {
    ActionSubmitResponseDto,
    BackfillRecordingTimesResponseDto,
    CancelFileUploadDto,
    CancelProcessingResponseDto,
    CancelUploadResponseDto,
    ConfirmUploadDto,
    CopyFilesResponseDto,
    CreateDownloadLinkDto,
    DeleteFileResponseDto,
    DeleteMissionResponseDto,
    DownloadLinkDto,
    DownloadResponseDto,
    DriveCreate,
    DriveImportResponseDto,
    ExistingFilenamesDto,
    ExistingFilenamesResponseDto,
    FileDto,
    FileEventsDto,
    FileExistsResponseDto,
    FileQueryDto,
    FileQueueEntriesDto,
    FileQueueEntryDto,
    FilesDto,
    FileVersionResponseDto,
    FileWithTopicDto,
    FoxgloveLinkResponseDto,
    FoxgloveLinksDto,
    FoxgloveLinksResponseDto,
    IsUploadingDto,
    KeepFileVersionDto,
    McapAttachmentsDto,
    MoveFilesResponseDto,
    NoQueryParametersDto,
    PaginatedQueryDto,
    RecalculateHashesResponseDto,
    ReextractTopicsResponseDto,
    StopJobResponseDto,
    StorageInsightsDto,
    StorageOverviewDto,
    StorageUploadersDto,
    SuccessResponseDto,
    TemporaryAccessRequestDto,
    TemporaryFileAccessesDto,
    TransferFilesDto,
    UpdateFile,
} from '@kleinkram/api-dto';
import {
    BodyOptionalSource,
    BodyString,
    BodyUUID,
    BodyUUIDArray,
} from '@kleinkram/validation';
import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    NotFoundException,
    Patch,
    Post,
    Put,
    Query,
    Res,
} from '@nestjs/common';
import { ApiCreatedResponse as SwaggerApiCreatedResponse } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { Response } from 'express';
import logger from '../../logger';
import { ParameterUuid } from '../../validation/parameter-decorators';
import { actionKeyOf, AddUser, AuthHeader } from '../auth/parameter-decorator';
import {
    AdminOnly,
    CanConfirmFileUpload,
    CanCopyFiles,
    CanCreate,
    CanCreateInMissionByBody,
    CanDeleteFile,
    CanDeleteMission,
    CanDeleteQueueItem,
    CanMoveFiles,
    CanReadFile,
    CanReadFiles,
    CanReadMission,
    CanWriteFile,
    fromBody,
    fromQuery,
    LoggedIn,
    UserOrPersonalKey,
} from '../auth/roles.decorator';

import { FoxgloveService } from '@/services/foxglove.service';
import { SystemAuditLogService } from '@/services/system-audit-log.service';
import {
    FileSource,
    MaintenanceJob,
    MAX_FOXGLOVE_LINK_BATCH_SIZE,
} from '@kleinkram/shared';

@Controller(['files'])
export class FileController {
    constructor(
        private readonly fileQueryService: FileQueryService,
        private readonly fileStorageService: FileStorageService,
        private readonly fileVersionService: FileVersionService,
        private readonly storageInsightsService: StorageInsightsService,
        private readonly fileLifecycleService: FileLifecycleService,
        private readonly queueService: QueueService,
        private readonly foxgloveService: FoxgloveService,
        private readonly systemAuditLogService: SystemAuditLogService,
        private readonly downloadLinkService: DownloadLinkService,
    ) {}

    @Get()
    @LoggedIn()
    @ApiOkResponse({
        description: 'Many Files',
        type: FilesDto,
    })
    async getMany(
        @Query() query: FileQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<FilesDto> {
        // A mission scoped API key may only ever list files of its own mission.
        // `resolveMissionScope` is the single place where that is enforced, so
        // this pre-check and `findMany` below cannot drift apart.
        const apiKeyMissionUuid = actionKeyOf(auth)?.mission.uuid;

        const projectUuids =
            query.projectUuids ??
            (query.projectUUID ? [query.projectUUID] : []);
        const { missionUuids } = this.fileQueryService.resolveMissionScope(
            query,
            apiKeyMissionUuid,
        );

        // we pre-check the access to give a proper error message
        // the actual findMany method will check access again per file
        await this.fileQueryService.checkResourceAccess(
            projectUuids,
            missionUuids,
            auth.user.uuid,
        );

        // also check access by patterns
        await this.fileQueryService.checkResourceAccessByName(
            query.projectPatterns ?? [],
            query.missionPatterns ?? [],
            auth.user.uuid,
        );

        // now fetch files, we only query files we have access to
        return await this.fileQueryService.findMany(
            query,
            auth.user.uuid,
            apiKeyMissionUuid,
        );
    }

    @Get(':uuid/download')
    @CanReadFile()
    @ApiOkResponse({
        description: 'Download link',
        type: DownloadResponseDto,
    })
    async download(
        @ParameterUuid('uuid') uuid: string,
        @QueryBoolean(
            'expires',
            'Whether the download link should stay valid for on week (false) or 4h (true)',
        )
        expires: boolean,

        @QueryBoolean(
            'preview_only',
            'Whether the download link is for preview only (true) or full download (false)',
        )
        previewOnly = false,
        @QueryOptionalUUID(
            'versionUuid',
            'UUID of the file version to download, defaults to the active version',
        )
        versionUuid: string | undefined,
        @AddUser() auth: AuthHeader,
        @Res({ passthrough: true }) response: Response,
    ): Promise<DownloadResponseDto> {
        logger.debug(`download ${uuid}: expires=${expires.toString()}`);
        const link = await this.fileStorageService.generateDownload(
            uuid,
            expires,
            previewOnly,
            auth.user,
            auth.apiKey?.action,
            versionUuid,
        );
        recordDownloadedVersion(response, link.versionUuid);
        return { url: link.url };
    }

    @Post(':uuid/download-links')
    @CanReadFile()
    @ApiCreatedResponse({
        description:
            'A link that anyone who has it can download the file with for 7 days. Every download through it is written to the audit log of the file.',
        type: DownloadLinkDto,
    })
    async createDownloadLink(
        @ParameterUuid('uuid') uuid: string,
        @Body() body: CreateDownloadLinkDto,
        @AddUser() auth: AuthHeader,
    ): Promise<DownloadLinkDto> {
        return this.downloadLinkService.create(
            uuid,
            auth.user,
            body.versionUuid,
            auth.apiKey?.action,
        );
    }

    @Delete(':uuid/download-links/:linkUuid')
    @CanReadFile()
    @ApiOkResponse({
        description:
            'Revokes a download link: it stops working at once. Allowed for the user who created the link and for users with write access to the file.',
        type: SuccessResponseDto,
    })
    async revokeDownloadLink(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('linkUuid') linkUuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<SuccessResponseDto> {
        await this.downloadLinkService.revoke(
            uuid,
            linkUuid,
            auth.user,
            actionKeyOf(auth),
        );
        return { success: true };
    }

    @Get(':uuid/attachments')
    @CanReadFile()
    @ApiOkResponse({
        description:
            'The attachments embedded in an MCAP file, with the byte offsets to read each one from the file.',
        type: McapAttachmentsDto,
    })
    async getAttachments(
        @ParameterUuid('uuid') uuid: string,
        @QueryOptionalUUID(
            'versionUuid',
            'UUID of the file version, defaults to the active version',
        )
        versionUuid: string | undefined,
    ): Promise<McapAttachmentsDto> {
        return this.fileStorageService.getAttachments(uuid, versionUuid);
    }

    @Post(':uuid/recover')
    @CanWriteFile()
    @ApiOkResponse({
        description: 'Recover broken MCAP file',
        type: ActionSubmitResponseDto,
    })
    async recover(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<ActionSubmitResponseDto> {
        const actionUUID = await this.fileLifecycleService.recoverMcap(
            uuid,
            auth.user,
        );
        return { actionUUID };
    }

    @Put(':uuid')
    @CanWriteFile()
    @ApiOkResponse({
        description: 'File',
        type: FileDto,
    })
    async update(
        @ParameterUuid('uuid') uuid: string,
        @Body() dto: UpdateFile,
        @AddUser() auth: AuthHeader,
    ): Promise<FileDto> {
        const file = await this.fileLifecycleService.update(
            uuid,
            dto,
            auth.user,
            auth.apiKey?.action,
            actionKeyOf(auth),
        );
        return plainToInstance(FileDto, file, {
            excludeExtraneousValues: true,
        });
    }

    @Patch()
    @CanMoveFiles()
    @ApiOkResponse({
        description: 'Move Files Response',
        type: MoveFilesResponseDto,
    })
    async moveFiles(
        @Body() body: TransferFilesDto,
        @AddUser() auth: AuthHeader,
    ): Promise<MoveFilesResponseDto> {
        await this.fileLifecycleService.moveFiles(
            body.fileUUIDs,
            body.missionUUID,
            auth.user,
            auth.apiKey?.action,
            body.renames ?? {},
        );
        return { success: true };
    }

    @Post('copy')
    @HttpCode(HttpStatus.ACCEPTED)
    @CanCopyFiles()
    @ApiAcceptedResponse({
        description:
            'UUIDs of the copies. They are UPLOADING until their data is ' +
            'copied in the background, then OK or ERROR.',
        type: CopyFilesResponseDto,
    })
    async copyFiles(
        @Body() body: TransferFilesDto,
        @AddUser() auth: AuthHeader,
    ): Promise<CopyFilesResponseDto> {
        const fileUUIDs = await this.fileLifecycleService.copyFiles(
            body.fileUUIDs,
            body.missionUUID,
            auth.user,
            body.renames ?? {},
        );
        return { fileUUIDs };
    }

    @Post('existingNames')
    @CanReadMission(fromBody('missionUUID'))
    @ApiOkResponse({
        description: 'The requested filenames that exist in the mission',
        type: ExistingFilenamesResponseDto,
    })
    async existingFilenames(
        @Body() body: ExistingFilenamesDto,
    ): Promise<ExistingFilenamesResponseDto> {
        const filenames = await this.fileLifecycleService.findExistingFilenames(
            body.missionUUID,
            body.filenames,
        );
        return { filenames };
    }

    @Get('oneByName')
    @CanReadMission(fromQuery('uuid'))
    @ApiOkResponse({
        description: 'File',
        type: FileDto,
    })
    async getOneFileByName(
        @QueryUUID('uuid', 'Mission UUID to search in') uuid: string,
        @QueryString('filename', 'Filename searched for') name: string,
    ): Promise<FileDto> {
        const file = await this.fileQueryService.findOneByName(uuid, name);
        if (!file) throw new NotFoundException('File not found');
        return plainToInstance(FileDto, file, {
            excludeExtraneousValues: true,
        });
    }

    @Delete('uploads')
    @UserOrPersonalKey()
    @OutputDto(CancelUploadResponseDto)
    async cancelUpload(
        @Body() dto: CancelFileUploadDto,
        @AddUser() auth: AuthHeader,
    ): Promise<CancelUploadResponseDto> {
        logger.debug(`cancelUpload ${JSON.stringify(dto)}`);
        await this.fileLifecycleService.cancelUpload(
            dto.uuids,
            dto.missionUuid,
            auth.user.uuid,
        );
        return { success: true };
    }

    @Delete(':uuid')
    @CanDeleteFile()
    @OutputDto(DeleteFileResponseDto)
    async deleteFile(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<DeleteFileResponseDto> {
        await this.fileLifecycleService.deleteFile(
            uuid,
            auth.user,
            auth.apiKey?.action,
        );
        return { success: true };
    }

    @Get('storage')
    @ApiOkResponse({
        description: 'Storage information',
        type: StorageOverviewDto,
    })
    // storage usage describes the shared infrastructure: only users who may
    // create projects (admins and members of an affiliation group) see it
    @CanCreate()
    async getStorage(): Promise<StorageOverviewDto> {
        return this.fileStorageService.getStorage();
    }

    @Get('storage/insights')
    @ApiOkResponse({
        description:
            'Stored data by month, project, file type and mission, from the recorded file sizes',
        type: StorageInsightsDto,
    })
    // only users who may create projects (admins and members of an
    // affiliation group) see it, each limited to what they can read
    @CanCreate()
    async getStorageInsights(
        @AddUser() auth: AuthHeader,
    ): Promise<StorageInsightsDto> {
        // non-admins: only the projects and missions they can read
        return this.storageInsightsService.getInsights(auth.user);
    }

    @Get('storage/insights/uploaders')
    @ApiOkResponse({
        description:
            'Stored data per user who uploaded it (names only, no email addresses)',
        type: StorageUploadersDto,
    })
    // who stores how much is personal data: admins only
    @AdminOnly()
    async getStorageUploaders(): Promise<StorageUploadersDto> {
        return this.storageInsightsService.getUploaders();
    }

    @Get('isUploading')
    @LoggedIn()
    @ApiOkResponse({
        description: 'Indicates if the current API user is uplaoding any files',
        type: IsUploadingDto,
    })
    async isUploading(
        @Query() _query: NoQueryParametersDto,
        @AddUser() auth: AuthHeader,
    ): Promise<IsUploadingDto> {
        return {
            isUploading: await this.fileLifecycleService.isUploading(
                auth.user.uuid,
            ),
        };
    }

    @Post('temporaryAccess')
    @CanCreateInMissionByBody()
    @ApiCreatedResponse({
        description: 'Temporary file access',
        type: TemporaryFileAccessesDto,
    })
    async getTemporaryAccess(
        @AddUser() auth: AuthHeader,
        @Body() body: TemporaryAccessRequestDto,
    ): Promise<TemporaryFileAccessesDto> {
        let source = body.source;
        if (!source) {
            source = FileSource.WEB_INTERFACE;
            if (auth.apiKey) {
                source = auth.apiKey.action
                    ? FileSource.ACTION
                    : FileSource.CLI;
            }
        }

        return await this.fileLifecycleService.getTemporaryAccess(
            body.filenames,
            body.missionUUID,
            auth.user.uuid,
            auth.apiKey?.action,
            source,
            body.fileSizes,
            body.newVersion ?? false,
            actionKeyOf(auth),
        );
    }

    @Delete()
    @CanDeleteMission(fromBody('missionUUID'))
    @ApiOkResponse({
        description: 'Delete Files Response',
        type: DeleteFileResponseDto,
    })
    async deleteMultiple(
        @BodyUUIDArray('uuids', 'List of File UUID to be deleted')
        uuids: string[],
        @BodyUUID('missionUUID', 'Mission UUID') missionUUID: string,
    ): Promise<DeleteFileResponseDto> {
        await this.fileLifecycleService.deleteMultiple(uuids, missionUUID);
        return { success: true };
    }

    @Get('exists')
    @CanReadFile(fromQuery('uuid'))
    @ApiOkResponse({
        description: 'File exists',
        type: FileExistsResponseDto,
    })
    async exists(
        @QueryUUID('uuid', 'FileUUID searched') uuid: string,
    ): Promise<FileExistsResponseDto> {
        return this.fileQueryService.exists(uuid);
    }

    @Post('resetS3Tags')
    @AdminOnly()
    @OutputDto(null)
    @SwaggerApiCreatedResponse({
        description: 'Resetting S3 tags completed',
    })
    async resetS3Tags(@AddUser() auth: AuthHeader): Promise<void> {
        await this.systemAuditLogService.recordMaintenanceStart(
            auth.user,
            MaintenanceJob.RESET_STORAGE_TAGS,
        );
        logger.debug('Resetting S3 tags');
        await this.fileStorageService.renameTags();
        logger.debug('Resetting S3 tags done');
    }

    @Post('recomputeFileSizes')
    @AdminOnly()
    @OutputDto(null)
    @SwaggerApiCreatedResponse({
        description: 'Recomputing file sizes completed',
    })
    async recomputeFileSizes(@AddUser() auth: AuthHeader): Promise<void> {
        await this.systemAuditLogService.recordMaintenanceStart(
            auth.user,
            MaintenanceJob.RECOMPUTE_FILE_SIZES,
        );
        logger.debug('Recomputing file sizes');
        await this.fileStorageService.recomputeFileSizes();
        logger.debug('Recomputing file sizes done');
    }

    @Post(':uuid/versions/:versionUuid/restore')
    @CanWriteFile()
    @ApiCreatedResponse({
        description: 'The version is the current one again',
        type: FileVersionResponseDto,
    })
    async restoreVersion(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('versionUuid') versionUuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<FileVersionResponseDto> {
        await this.fileVersionService.restore(
            uuid,
            versionUuid,
            auth.user,
            auth.apiKey?.action,
        );
        return { success: true };
    }

    @Put(':uuid/versions/:versionUuid/keep')
    @CanWriteFile()
    @ApiOkResponse({
        description: 'Whether the version is kept forever was changed',
        type: FileVersionResponseDto,
    })
    async keepVersion(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('versionUuid') versionUuid: string,
        @Body() body: KeepFileVersionDto,
    ): Promise<FileVersionResponseDto> {
        await this.fileVersionService.setKeepForever(
            uuid,
            versionUuid,
            body.keepForever,
        );
        return { success: true };
    }

    @Delete(':uuid/versions/:versionUuid')
    @CanDeleteFile()
    @ApiOkResponse({
        description: 'The version is deleted',
        type: FileVersionResponseDto,
    })
    async deleteVersion(
        @ParameterUuid('uuid') uuid: string,
        @ParameterUuid('versionUuid') versionUuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<FileVersionResponseDto> {
        await this.fileVersionService.delete(
            uuid,
            versionUuid,
            auth.user,
            auth.apiKey?.action,
        );
        return { success: true };
    }

    @Get(':uuid/events')
    @CanReadFile()
    @ApiOkResponse({
        description: 'Get history/events for a file, newest first',
        type: FileEventsDto,
    })
    async getEvents(
        @ParameterUuid('uuid') uuid: string,
        @Query() query: PaginatedQueryDto,
        @AddUser() auth: AuthHeader,
    ): Promise<FileEventsDto> {
        return this.fileQueryService.getFileEvents(
            uuid,
            auth.user,
            query.skip,
            query.take,
            actionKeyOf(auth),
        );
    }

    @Post('reextractTopics')
    @AdminOnly()
    @ApiCreatedResponse({
        description: 'Reextracting topics completed',
        type: ReextractTopicsResponseDto,
    })
    async reextractTopics(
        @AddUser() auth: AuthHeader,
    ): Promise<ReextractTopicsResponseDto> {
        await this.systemAuditLogService.recordMaintenanceStart(
            auth.user,
            MaintenanceJob.REEXTRACT_TOPICS,
        );
        logger.debug('Triggering manual topic extraction for missing files');
        const count = await this.fileLifecycleService.reextractMissingTopics();
        return { count };
    }

    @Get(':uuid/foxglove-link')
    @CanReadFile()
    @ApiOkResponse({
        description: 'Generates a signed link for Foxglove Studio.',
        type: FoxgloveLinkResponseDto,
    })
    async getFoxgloveLink(
        @ParameterUuid('uuid') uuid: string,
        @AddUser() auth: AuthHeader,
    ): Promise<{ url: string }> {
        const url = await this.foxgloveService.generateFoxgloveUrl(
            uuid,
            auth.user,
        );
        return { url };
    }

    @Post('foxglove-links')
    @HttpCode(HttpStatus.OK)
    @CanReadFiles('fileUuids', MAX_FOXGLOVE_LINK_BATCH_SIZE)
    @ApiOkResponse({
        description:
            'Signed links that open the files in Foxglove Studio, all in one request.',
        type: FoxgloveLinksResponseDto,
    })
    async getFoxgloveLinks(
        @Body() body: FoxgloveLinksDto,
        @AddUser() auth: AuthHeader,
    ): Promise<FoxgloveLinksResponseDto> {
        const links = await this.foxgloveService.generateFoxgloveLinks(
            body.fileUuids,
            auth.user,
        );
        return { links };
    }

    @Post('import/drive')
    @CanCreateInMissionByBody()
    @ApiCreatedResponse({
        type: DriveImportResponseDto,
    })
    async importFromDrive(
        @Body() body: DriveCreate,
        @AddUser() authHeader: AuthHeader,
    ): Promise<DriveImportResponseDto> {
        await this.queueService.importFromDrive(body, authHeader.user);
        return {
            success: true,
        };
    }

    @Post('upload/confirm')
    @CanConfirmFileUpload()
    @ApiCreatedResponse({
        type: ConfirmUploadDto,
    })
    async confirmUpload(
        @BodyUUID('uuid', 'File UUID of file that successfully uploaded')
        uuid: string,
        @BodyString('md5', 'MD5 hash to validate uncorrupted upload')
        md5: string,
        @BodyOptionalSource(
            'source',
            'Source of the upload (CLI, Web Interface, etc.)',
        )
        source: FileSource | undefined,
        @AddUser() auth: AuthHeader,
    ): Promise<ConfirmUploadDto> {
        let _source = source;
        if (!_source) {
            _source = FileSource.WEB_INTERFACE;
            if (auth.apiKey) {
                _source = auth.apiKey.action
                    ? FileSource.ACTION
                    : FileSource.CLI;
            }
        }
        await this.queueService.confirmUpload(
            uuid,
            md5,
            auth.user,
            _source,
            auth.apiKey?.action,
        );
        return {
            success: true,
        };
    }

    @Post('maintenance/recalculate-hashes')
    @AdminOnly()
    @ApiCreatedResponse({
        description: 'Recalculating hashes completed',
        type: RecalculateHashesResponseDto,
    })
    async recalculateHashes(
        @AddUser() auth: AuthHeader,
    ): Promise<RecalculateHashesResponseDto> {
        await this.systemAuditLogService.recordMaintenanceStart(
            auth.user,
            MaintenanceJob.RECALCULATE_HASHES,
        );
        return await this.queueService.recalculateHashes();
    }

    @Post('maintenance/backfill-recording-times')
    @AdminOnly()
    @ApiCreatedResponse({
        description: 'Recording time backfill scheduled',
        type: BackfillRecordingTimesResponseDto,
    })
    async backfillRecordingTimes(
        @AddUser() auth: AuthHeader,
    ): Promise<BackfillRecordingTimesResponseDto> {
        await this.systemAuditLogService.recordMaintenanceStart(
            auth.user,
            MaintenanceJob.BACKFILL_RECORDING_TIMES,
        );
        logger.debug('Triggering manual recording time backfill');
        return await this.queueService.backfillRecordingTimes();
    }

    @Get('queue')
    @LoggedIn()
    @ApiOkResponse({
        type: FileQueueEntriesDto,
    })
    async active(
        @QueryDate('startDate', 'Start of time range to filter queue by')
        startDate: string,
        @QueryOptionalString('stateFilter', 'State of QueueEntity to filter by')
        stateFilter: string,
        @QuerySkip('skip') skip: number,
        @QueryTake('take') take: number,
        @AddUser() user: AuthHeader,
    ): Promise<FileQueueEntriesDto> {
        const date = new Date(startDate);
        if (Number.isNaN(date.getTime())) {
            throw new BadRequestException(
                `Invalid startDate: "${startDate}". Expected ISO 8601 format.`,
            );
        }

        const [data, count] = await this.queueService.active(
            date,
            stateFilter,
            user.user.uuid,
            skip,
            take,
        );

        return plainToInstance(
            FileQueueEntriesDto,
            {
                data: data as unknown as FileQueueEntryDto[],
                count,
                skip,
                take,
            },
            { excludeExtraneousValues: true },
        );
    }

    @Delete('queue/:uuid')
    @CanDeleteQueueItem()
    @ApiOkResponse({
        type: DeleteMissionResponseDto,
    })
    async deleteQueueItem(
        @BodyUUID('missionUUID', 'Mission UUID') missionUUID: string,
        @ParameterUuid('uuid') uuid: string,
    ): Promise<DeleteMissionResponseDto> {
        return this.queueService.delete(missionUUID, uuid);
    }

    @Post('queue/:uuid/cancel')
    @CanDeleteQueueItem()
    @ApiCreatedResponse({
        type: CancelProcessingResponseDto,
    })
    async cancelProcessing(
        @ParameterUuid('uuid') queueUUID: string,
        @BodyUUID('missionUUID', 'Mission UUID of Queue') missionUUID: string,
    ): Promise<CancelProcessingResponseDto> {
        return this.queueService.cancelProcessing(queueUUID, missionUUID);
    }

    @Post('queue/:uuid/stop')
    @CanDeleteQueueItem()
    @ApiCreatedResponse({
        type: StopJobResponseDto,
    })
    async stopJob(
        @ParameterUuid('uuid') queueUUID: string,
    ): Promise<StopJobResponseDto> {
        await this.queueService.stopJob(queueUUID);
        return { success: true };
    }

    @Get(':uuid')
    @CanReadFile()
    @ApiOkResponse({
        description: 'File',
        type: FileWithTopicDto,
    })
    async getFileById(
        @ParameterUuid('uuid') uuid: string,
    ): Promise<FileWithTopicDto> {
        const file = await this.fileQueryService.findOne(uuid);
        return plainToInstance(FileWithTopicDto, file, {
            excludeExtraneousValues: true,
        });
    }
}
