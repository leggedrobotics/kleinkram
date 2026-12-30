import { addAccessConstraints } from '@/endpoints/auth/auth-helper';
import { isAdmin } from '@/endpoints/auth/key-scope';
import { actionKeyOf, AuthHeader } from '@/endpoints/auth/parameter-decorator';
import { actionEntityToDto } from '@/serialization/action';
import {
    ActionDto,
    ActionLogsDto,
    ActionLogsQueryDto,
    ActionQuery,
    ActionScriptDto,
    ActionsDto,
    ActionSubmitResponseDto,
    SortOrder,
    SubmitActionDto,
    SubmitActionMulti,
    SubmitScriptActionDto,
} from '@kleinkram/api-dto';
import { ActionTemplateEntity } from '@kleinkram/backend-common/entities/action/action-template.entity';
import { ActionEntity } from '@kleinkram/backend-common/entities/action/action.entity';
import { FileVersionEntity } from '@kleinkram/backend-common/entities/file/file-version.entity';
import { FileEntity } from '@kleinkram/backend-common/entities/file/file.entity';
import { MissionEntity } from '@kleinkram/backend-common/entities/mission/mission.entity';
import { UserEntity } from '@kleinkram/backend-common/entities/user/user.entity';
import environment from '@kleinkram/backend-common/environment';
import { quoteLogQlString } from '@kleinkram/backend-common/loki/logql';
import { ActionDispatcherService } from '@kleinkram/backend-common/modules/action-dispatcher/action-dispatcher.service';
import {
    contentDisposition,
    OPAQUE_CONTENT_TYPE,
} from '@kleinkram/backend-common/modules/storage/response-headers';
import { IStorageBucket } from '@kleinkram/backend-common/modules/storage/types';
import {
    ActionTriggerSource,
    ArtifactState,
    isCancelableActionState,
    LogType,
    MAX_ACTION_SCRIPT_BYTES,
    SCRIPT_RUNNER_TEMPLATE_NAME,
} from '@kleinkram/shared';
import {
    BadRequestException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Brackets, Repository, SelectQueryBuilder } from 'typeorm';
import logger from '../logger';
import { addSort, escapeLike } from './utilities';

// `sortBy` is user input that ends up in ORDER BY, so only these keys (the
// sortable columns of the actions table) are accepted.
/* eslint-disable @typescript-eslint/naming-convention */
const FIND_ALL_SORT_KEYS = {
    createdAt: 'action.createdAt',
    updatedAt: 'action.updatedAt',
    state: 'action.state',
    state_cause: 'action.state_cause',
    'mission.name': 'mission.name',
    'template.name': 'template.name',
    'template.image_name': 'template.image_name',
    'creator.name': 'creator.name',
};
/* eslint-enable @typescript-eslint/naming-convention */

interface LokiStream {
    stream: Record<string, string>;
    values: [string, string][];
}

interface LokiResponse {
    status: string;
    data: {
        resultType: string;
        result: LokiStream[];
    };
}

@Injectable()
export class ActionService {
    constructor(
        @InjectRepository(ActionEntity)
        private actionRepository: Repository<ActionEntity>,
        @InjectRepository(UserEntity)
        private userRepository: Repository<UserEntity>,
        @InjectRepository(MissionEntity)
        private missionRepository: Repository<MissionEntity>,

        @InjectRepository(ActionTemplateEntity)
        private actionTemplateRepository: Repository<ActionTemplateEntity>,

        private readonly actionDispatcher: ActionDispatcherService,
        @Inject('ArtifactStorageBucket')
        private readonly artifactStorage: IStorageBucket,
        @Inject('ScriptStorageBucket')
        private readonly scriptStorage: IStorageBucket,
    ) {}

    async submit(
        data: SubmitActionDto,
        auth: AuthHeader,
    ): Promise<ActionSubmitResponseDto> {
        const creator = await this.userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
        });

        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: data.missionUUID },
        });

        // The container gets the file's uuid only, but it should not be able
        // to point an action at a file outside the mission it runs in.
        if (
            data.fileUUID &&
            !(await this.missionRepository.manager.exists(FileEntity, {
                where: { uuid: data.fileUUID, mission: { uuid: mission.uuid } },
            }))
        ) {
            throw new BadRequestException(
                'The file does not belong to the mission',
            );
        }

        const actionUUID = await this.actionDispatcher.dispatch(
            data.templateUUID,
            mission,
            creator,
            ActionTriggerSource.MANUAL,
            undefined,
            data.fileUUID ? { fileUuid: data.fileUUID } : {},
        );

        return { actionUUID };
    }

    /**
     * Submits a single-file Python script as an action.
     *
     * The script is stored in the scripts bucket and the action is dispatched
     * against the shared `script-runner` template, which fetches the object at
     * runtime. Nothing is built, and no image is pushed.
     */
    async submitScript(
        data: SubmitScriptActionDto,
        auth: AuthHeader,
    ): Promise<ActionSubmitResponseDto> {
        const scriptBytes = Buffer.byteLength(data.script, 'utf8');
        if (scriptBytes > MAX_ACTION_SCRIPT_BYTES) {
            throw new BadRequestException(
                `Script is ${scriptBytes.toString()} bytes, the limit is ${MAX_ACTION_SCRIPT_BYTES.toString()} bytes. Build a Docker action for anything larger.`,
            );
        }

        const template = await this.actionTemplateRepository.findOne({
            // Only the platform-owned template qualifies. Matching the name alone
            // would hand every submitted script to whatever image a same-named,
            // user-made template happens to point at.
            where: {
                name: SCRIPT_RUNNER_TEMPLATE_NAME,
                isSystem: true,
                isArchived: false,
            },
            order: { version: 'DESC' },
        });

        if (!template) {
            throw new BadRequestException(
                `This deployment has no \`${SCRIPT_RUNNER_TEMPLATE_NAME}\` action template. Ask an administrator to install it.`,
            );
        }

        if (
            data.maxRuntimeHours !== undefined &&
            data.maxRuntimeHours > template.maxRuntime
        ) {
            throw new BadRequestException(
                `The requested runtime of ${data.maxRuntimeHours.toString()}h exceeds the ${template.maxRuntime.toString()}h the \`${SCRIPT_RUNNER_TEMPLATE_NAME}\` template allows.`,
            );
        }

        const creator = await this.userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
        });

        const mission = await this.missionRepository.findOneOrFail({
            where: { uuid: data.missionUUID },
        });

        const scriptObject = await this.storeScript(data, mission, creator);

        try {
            const actionUUID = await this.actionDispatcher.dispatch(
                template.uuid,
                mission,
                creator,
                ActionTriggerSource.MANUAL,
                undefined,
                { scriptObject, maxRuntimeHours: data.maxRuntimeHours },
            );
            return { actionUUID };
        } catch (error) {
            // The dispatcher may already have saved the action, and keeps it
            // as UNPROCESSABLE when no worker takes it; that row still shows
            // its script. Only an object nothing points at is an orphan.
            const referenced = await this.actionRepository.exists({
                where: { scriptObject },
            });
            if (!referenced) {
                await this.deleteScript(scriptObject);
            }
            throw error;
        }
    }

    /**
     * Read back the script a script action ran.
     *
     * Returned inline rather than behind a presigned link: scripts are capped
     * at 1 MiB on submit, and the point of storing them is that the exact
     * source behind an artifact stays readable afterwards.
     */
    async getScript(uuid: string): Promise<ActionScriptDto> {
        const action = await this.actionRepository.findOneOrFail({
            where: { uuid },
        });

        if (!action.scriptObject) {
            throw new NotFoundException(
                'This action did not run a submitted script.',
            );
        }

        // Streamed straight into memory: scripts are capped at 1 MiB, so there
        // is nothing to gain from a round trip through a temporary file.
        const stream = await this.scriptStorage.getFileStream(
            action.scriptObject,
        );
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
            chunks.push(Buffer.from(chunk as Uint8Array));
        }

        // `storeScript` records the submitted name as user metadata, not as an
        // object tag; S3 keeps those in separate namespaces.
        const info = await this.scriptStorage
            .getFileInfo(action.scriptObject)
            .catch(() => {
                return;
            });

        return {
            filename: info?.metaData.filename ?? 'script.py',
            content: Buffer.concat(chunks).toString('utf8'),
        };
    }

    /**
     * Writes the submitted script to the scripts bucket and returns its key.
     *
     * The bucket only takes files, so the body goes through a temporary file
     * that is removed again whether or not the upload succeeds.
     */
    private async storeScript(
        data: SubmitScriptActionDto,
        mission: MissionEntity,
        creator: UserEntity,
    ): Promise<string> {
        const scriptObject = `${mission.uuid}/${randomUUID()}.py`;
        const temporaryPath = path.join(
            tmpdir(),
            `kleinkram-script-${randomUUID()}`,
        );

        try {
            await writeFile(temporaryPath, data.script, 'utf8');
            await this.scriptStorage.uploadFile(scriptObject, temporaryPath, {
                filename: data.filename,
                missionUuid: mission.uuid,
                creatorUuid: creator.uuid,
            });
        } finally {
            await rm(temporaryPath, { force: true });
        }

        return scriptObject;
    }

    async multiSubmit(
        data: SubmitActionMulti,
        user: AuthHeader,
    ): Promise<ActionSubmitResponseDto[]> {
        return Promise.all(
            data.missionUUIDs.map((uuid) =>
                this.submit(
                    { missionUUID: uuid, templateUUID: data.templateUUID },
                    user,
                ),
            ),
        );
    }

    async findAll(query: ActionQuery, auth: AuthHeader): Promise<ActionsDto> {
        const {
            skip,
            take,
            sortBy,
            sortDirection,
            search,
            projectUuid,
            missionUuid,
            states,
        } = query;
        const user = await this.userRepository.findOneOrFail({
            where: { uuid: auth.user.uuid },
        });
        const callerIsAdmin = isAdmin(user);

        const qb = this.buildBaseActionQuery();

        // Standard Filters
        if (projectUuid)
            qb.andWhere('project.uuid = :projectUuid', { projectUuid });
        if (missionUuid)
            qb.andWhere('mission.uuid = :missionUuid', { missionUuid });
        if (search) this.applySearchFilter(qb, search);

        // State Filter (Replaces /running endpoint)
        // an empty list means no state filter (`IN ()` isn't valid SQL)
        if (states && states.length > 0) {
            qb.andWhere('action.state IN (:...states)', { states });
        }

        if (query.templateName) {
            qb.andWhere('template.name ILIKE :templateName', {
                templateName: `%${escapeLike(query.templateName)}%`,
            });
        }

        // Sorting
        if (
            sortBy &&
            sortDirection &&
            ['ASC', 'DESC'].includes(sortDirection)
        ) {
            addSort(
                qb,
                FIND_ALL_SORT_KEYS,
                sortBy,
                sortDirection === 'ASC' ? SortOrder.ASC : SortOrder.DESC,
            );
        } else {
            // Default sort: newest first
            qb.orderBy('action.createdAt', 'DESC');
        }

        // Security
        if (!callerIsAdmin) {
            addAccessConstraints(qb, auth.user.uuid);
        }
        // an action lists only the actions of its own mission, like its
        // triggers, missions and files
        const actionKey = actionKeyOf(auth);
        if (actionKey) {
            qb.andWhere('mission.uuid = :actionKeyMissionUuid', {
                actionKeyMissionUuid: actionKey.mission.uuid,
            });
        }

        const [actions, count] = await qb
            .skip(skip)
            .take(take)
            .getManyAndCount();

        return {
            count,
            skip: skip ?? 0,
            take: take ?? count,
            data: actions.map((element) => actionEntityToDto(element)),
        };
    }

    async details(actionUuid: string): Promise<ActionDto> {
        const action = await this.actionRepository.findOneOrFail({
            where: { uuid: actionUuid },
            relations: {
                mission: {
                    project: true,
                },

                creator: true,

                template: {
                    creator: true,
                },

                worker: true,
            },
        });
        // the mission was deleted: its actions are hidden with it
        if (!action.mission) throw new NotFoundException('Action not found');

        const dto = actionEntityToDto(action);

        if (dto.artifacts === ArtifactState.UPLOADED) {
            dto.artifactUrl = await this.generateArtifactUrl(
                dto.artifactUrl,
                action,
            );
        }

        return dto;
    }

    async getLogs(
        actionUuid: string,
        query: ActionLogsQueryDto,
    ): Promise<ActionLogsDto> {
        const action = await this.actionRepository.findOneOrFail({
            where: { uuid: actionUuid },
            select: {
                uuid: true,
                createdAt: true,
                executionEndedAt: true,
            },
        });

        const start = action.createdAt.getTime() * 1_000_000; // Nanoseconds
        // Add 1 minute buffer to end time or use current time if running
        const end =
            (action.executionEndedAt?.getTime() ?? Date.now()) * 1_000_000 +
            60_000_000_000;

        let logQl = `{job="queue-consumer"} | json action_run_uuid="labels.action_run_uuid" | action_run_uuid=${quoteLogQlString(actionUuid)}`;
        if (query.search) {
            logQl += ` |= ${quoteLogQlString(query.search)}`;
        }
        if (query.level) {
            // The queue consumer ships each line as JSON with its stream in "type"
            logQl += ` | json | type=${quoteLogQlString(query.level)}`;
        }

        try {
            let response;
            const lokiUrl = environment.LOKI_URL;
            try {
                response = await axios.get<LokiResponse>(
                    `${lokiUrl}/loki/api/v1/query_range`,
                    {
                        params: {
                            query: logQl,
                            start: start.toString(),
                            end: end.toString(),
                            limit: 50_000,
                            direction: 'FORWARD',
                        },
                        timeout: 2000,
                    },
                );
            } catch (error) {
                if (
                    axios.isAxiosError(error) &&
                    error.response?.status === 400
                ) {
                    logger.warn(
                        `Loki query with limit 50000 failed, retrying with 5000. Verify Loki config "max_entries_limit_per_query".`,
                    );
                    response = await axios.get<LokiResponse>(
                        `${lokiUrl}/loki/api/v1/query_range`,
                        {
                            params: {
                                query: logQl,
                                start: start.toString(),
                                end: end.toString(),
                                limit: 5000,
                                direction: 'FORWARD',
                            },
                            timeout: 2000,
                        },
                    );
                } else {
                    throw error;
                }
            }

            const result = response.data.data.result;
            const streams: LokiStream[] = Array.isArray(result) ? result : [];

            // Flatten all streams
            const allLogs = streams.flatMap((stream) =>
                stream.values.map((value) => {
                    const [tsNs, lineJson] = value;
                    try {
                        const parsed = JSON.parse(lineJson) as unknown;

                        if (
                            typeof parsed !== 'object' ||
                            parsed === null ||
                            !('message' in parsed) ||
                            typeof parsed.message !== 'string'
                        ) {
                            throw new Error('Invalid log format');
                        }

                        const validParsed = parsed as {
                            timestamp?: string;
                            message: string;
                            type?: LogType;
                        };
                        return {
                            timestamp:
                                validParsed.timestamp ??
                                new Date(
                                    Number.parseInt(tsNs.slice(0, 13)),
                                ).toISOString(),
                            message: validParsed.message,
                            type: validParsed.type ?? ('stdout' as LogType),
                            _tsNs: tsNs,
                        };
                    } catch {
                        return {
                            timestamp: new Date(
                                Number.parseInt(tsNs.slice(0, 13)),
                            ).toISOString(),
                            message:
                                typeof lineJson === 'string'
                                    ? lineJson
                                    : JSON.stringify(lineJson),
                            type: 'stdout' as LogType,
                            _tsNs: tsNs,
                        };
                    }
                }),
            );

            // First strictly compare exact ISO strings (Docker log timestamp has nanosec encoding format).
            // Then fallback to tsNs Loki timestamps.
            allLogs.sort((a, b) => {
                const cmp = a.timestamp.localeCompare(b.timestamp);
                if (cmp !== 0) {
                    return cmp;
                }

                const tsNsA =
                    '_tsNs' in a && typeof a._tsNs === 'string'
                        ? BigInt(a._tsNs)
                        : BigInt(new Date(a.timestamp).getTime()) * 1_000_000n;
                const tsNsB =
                    '_tsNs' in b && typeof b._tsNs === 'string'
                        ? BigInt(b._tsNs)
                        : BigInt(new Date(b.timestamp).getTime()) * 1_000_000n;

                if (tsNsA < tsNsB) {
                    return -1;
                }
                if (tsNsA > tsNsB) {
                    return 1;
                }
                return 0;
            });

            for (const log of allLogs) {
                if ('_tsNs' in log) {
                    delete (log as Record<string, unknown>)._tsNs;
                }
            }

            const count = allLogs.length;
            const data = allLogs.slice(query.skip, query.skip + query.take);

            return {
                count,
                skip: query.skip,
                take: query.take,
                data,
            };
        } catch (error) {
            logger.error(
                `Failed to fetch logs from Loki for ${actionUuid}: ${String(
                    error,
                )}`,
            );
            return {
                count: 0,
                skip: query.skip,
                take: query.take,
                data: [],
            };
        }
    }

    async delete(actionUUID: string): Promise<boolean> {
        const action = await this.actionRepository.findOne({
            where: { uuid: actionUUID },
            select: { uuid: true, scriptObject: true },
        });
        await this.actionRepository.manager.transaction(async (manager) => {
            await manager.query(
                `UPDATE file_event e SET "actionName" = t.name
                 FROM action a JOIN action_template t ON t.uuid = a."templateUuid"
                 WHERE a.uuid = $1 AND e."actionUuid" = a.uuid AND e."actionName" IS NULL`,
                [actionUUID],
            );
            await manager.delete(ActionEntity, actionUUID);
        });

        // Every script object belongs to exactly one action, so once the
        // action is gone nothing can reach the source any more.
        if (action?.scriptObject) {
            await this.deleteScript(action.scriptObject);
        }
        return true;
    }

    /**
     * Best-effort removal of a stored script. A failure is logged rather than
     * raised: the caller's own operation has already succeeded or failed, and
     * a leftover object is only wasted space.
     */
    private async deleteScript(scriptObject: string): Promise<void> {
        await this.scriptStorage.deleteFile(scriptObject).catch(() => {
            logger.warn(`Could not remove stored script ${scriptObject}`);
        });
    }

    /**
     * @param actorUuid the user canceling, recorded in the action's history
     */
    async cancel(actionUUID: string, actorUuid: string): Promise<void> {
        const action = await this.actionRepository.findOneOrFail({
            where: { uuid: actionUUID },
        });

        if (!isCancelableActionState(action.state)) {
            throw new BadRequestException(
                `Cannot cancel action in state: ${action.state}`,
            );
        }

        await this.actionDispatcher.stopAction(actionUUID, actorUuid);
    }

    /**
     * Appends `auditLog` to the audit log of the action. The entry is appended
     * in SQL, so requests of one action that arrive at the same time do not
     * overwrite each other's entries.
     */
    async writeAuditLog(
        actionUuid: string,
        auditLog: { method: string; url: string; message?: string },
        downloadedVersionUuid?: string,
    ): Promise<void> {
        if (downloadedVersionUuid !== undefined) {
            try {
                const version = await this.actionRepository.manager.findOne(
                    FileVersionEntity,
                    {
                        where: { uuid: downloadedVersionUuid },
                        select: { uuid: true, size: true },
                    },
                );
                const size = version?.size;
                if (size !== undefined && size > 0) {
                    auditLog.message = `Downloaded ${size.toString()}`;
                }
            } catch (error) {
                logger.warn(
                    `Failed to fetch file size for audit log: ${String(error)}`,
                );
            }
        }

        await this.actionRepository
            .createQueryBuilder()
            .update(ActionEntity)
            .set({
                auditLogs: () =>
                    `(coalesce("auditLogs"::jsonb, '[]'::jsonb) || :entry::jsonb)::json`,
            })
            .setParameter('entry', JSON.stringify([auditLog]))
            .where('uuid = :actionUuid', { actionUuid })
            .execute();
    }

    private buildBaseActionQuery(): SelectQueryBuilder<ActionEntity> {
        return (
            this.actionRepository
                .createQueryBuilder('action')
                // inner join: actions of deleted missions are hidden with them
                .innerJoinAndSelect('action.mission', 'mission')
                .leftJoinAndSelect('mission.project', 'project')
                .leftJoinAndSelect('action.template', 'template')
                .leftJoinAndSelect('template.creator', 'templateCreator')
                .leftJoinAndSelect('action.creator', 'creator')
        );
    }

    private applySearchFilter(
        qb: SelectQueryBuilder<ActionEntity>,
        search: string,
    ): void {
        qb.andWhere(
            new Brackets((sub) => {
                sub.where('template.name ILIKE :searchTerm', {
                    searchTerm: `%${escapeLike(search)}%`,
                })
                    .orWhere('action.state_cause ILIKE :searchTerm', {
                        searchTerm: `%${escapeLike(search)}%`,
                    })
                    .orWhere('template.image_name ILIKE :searchTerm', {
                        searchTerm: `%${escapeLike(search)}%`,
                    });
            }),
        );
    }

    private async generateArtifactUrl(
        currentUrl: string,
        action: ActionEntity,
    ): Promise<string> {
        const bucketName = environment.S3_ARTIFACTS_BUCKET_NAME;

        if (currentUrl && !currentUrl.includes(bucketName)) {
            return currentUrl;
        }

        try {
            const friendlyFilename = `${action.template?.name ?? 'artifact'}-${action.uuid}.tar.gz`;

            return await this.artifactStorage.getPresignedDownloadUrl(
                `${action.uuid}.tar.gz`,
                4 * 60 * 60,
                {
                    contentType: OPAQUE_CONTENT_TYPE,
                    contentDisposition: contentDisposition(friendlyFilename),
                },
            );
        } catch (error) {
            logger.error(
                `Failed to generate presigned URL for action ${action.uuid}:`,
                error,
            );
            return '';
        }
    }
}
