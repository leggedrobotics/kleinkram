import { ProjectReadmeDto, UpdateProjectReadmeDto } from '@kleinkram/api-dto';
import {
    ProjectEntity,
    ProjectReadmeEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import { ProjectEventType } from '@kleinkram/shared';
import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { Repository } from 'typeorm';
import logger from '../logger';
import { isUniqueViolation } from './database-errors';
import {
    countChangedLines,
    ProjectAuditService,
    summarizeText,
} from './project-audit.service';

const README_CHANGED_MESSAGE =
    'The README was changed by someone else in the meantime';

/** Concurrent saves without a base version retry on the next version. */
const MAX_ATTEMPTS = 5;

@Injectable()
export class ProjectReadmeService {
    constructor(
        @InjectRepository(ProjectReadmeEntity)
        private readonly readmeRepository: Repository<ProjectReadmeEntity>,
        @InjectRepository(ProjectEntity)
        private readonly projectRepository: Repository<ProjectEntity>,
        private readonly projectAudit: ProjectAuditService,
    ) {}

    async get(projectUuid: string): Promise<ProjectReadmeDto> {
        await this.assertProjectExists(projectUuid);
        return this.toDto(await this.findNewest(projectUuid));
    }

    async update(
        projectUuid: string,
        { content, baseVersion }: UpdateProjectReadmeDto,
        author: UserEntity,
    ): Promise<ProjectReadmeDto> {
        await this.assertProjectExists(projectUuid);

        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            // one read for both: the unique index then notices every save
            // in between
            const { current, latest } = await this.findVersions(projectUuid);
            if (baseVersion !== undefined && baseVersion !== current) break;

            try {
                const saved = await this.readmeRepository.save(
                    this.readmeRepository.create({
                        project: { uuid: projectUuid },
                        version: latest + 1,
                        content,
                        author,
                    }),
                );
                await this.logChange(projectUuid, current, saved, author);
                return this.toDto(saved);
            } catch (error: unknown) {
                // someone else saved this version first
                if (!isUniqueViolation(error)) throw error;
                if (baseVersion !== undefined) break;
            }
        }
        throw new ConflictException(README_CHANGED_MESSAGE);
    }

    async remove(projectUuid: string, actor: UserEntity): Promise<void> {
        await this.assertProjectExists(projectUuid);
        // one statement deletes and names the versions, so the event records
        // the version this request removed; a delete that finds none left
        // records nothing
        const result = await this.readmeRepository
            .createQueryBuilder()
            .update()
            .set({ deletedAt: () => 'now()' })
            .where('"projectUuid" = :projectUuid', { projectUuid })
            .andWhere('"deletedAt" IS NULL')
            .returning('version')
            .execute();
        const removed = Math.max(
            0,
            ...(result.raw as { version: number }[]).map((row) => row.version),
        );
        if (removed > 0) {
            await this.logChange(projectUuid, removed, null, actor);
        }
    }

    /**
     * Records a new README version, or the removal of the README (`saved`
     * null), against version `previous` (0: none). The texts are recorded by
     * length, hash and changed lines; the versions keep the text.
     */
    private async logChange(
        projectUuid: string,
        previous: number,
        saved: ProjectReadmeEntity | null,
        actor: UserEntity,
    ): Promise<void> {
        // the README is saved: a failure here only costs the audit entry
        try {
            const [project, before] = await Promise.all([
                this.projectRepository.findOneBy({ uuid: projectUuid }),
                previous === 0
                    ? null
                    : this.readmeRepository.findOne({
                          where: {
                              project: { uuid: projectUuid },
                              version: previous,
                          },
                          withDeleted: true,
                      }),
            ]);
            if (!project) return;
            const beforeText = before?.content ?? '';
            const afterText = saved?.content ?? '';
            await this.projectAudit.record(this.readmeRepository.manager, {
                type: ProjectEventType.PROJECT_README_CHANGED,
                project,
                actor,
                details: {
                    readme: {
                        before: before
                            ? summarizeText(beforeText, before.version)
                            : null,
                        after: saved
                            ? summarizeText(afterText, saved.version)
                            : null,
                    },
                    lines: countChangedLines(beforeText, afterText),
                },
            });
        } catch (error) {
            logger.error(
                `Failed to record the README change of project ${projectUuid}: ${String(error)}`,
            );
        }
    }

    /**
     * The version of the README (0 if there is none) and the highest one ever
     * used. Deleted versions count, so that no number is used twice.
     */
    private async findVersions(
        projectUuid: string,
    ): Promise<{ current: number; latest: number }> {
        const newest = await this.readmeRepository
            .createQueryBuilder('readme')
            .withDeleted()
            // not the content, which can be long
            .select(['readme.uuid', 'readme.version', 'readme.deletedAt'])
            .where('readme.projectUuid = :projectUuid', { projectUuid })
            .orderBy('readme.version', 'DESC')
            .limit(1)
            .getOne();
        const latest = newest?.version ?? 0;
        // a deletion takes every version there is
        return { current: newest?.deletedAt ? 0 : latest, latest };
    }

    private findNewest(
        projectUuid: string,
    ): Promise<ProjectReadmeEntity | null> {
        return this.readmeRepository.findOne({
            where: { project: { uuid: projectUuid } },
            relations: { author: true },
            order: { version: 'DESC' },
        });
    }

    private async assertProjectExists(projectUuid: string): Promise<void> {
        const exists = await this.projectRepository.existsBy({
            uuid: projectUuid,
        });
        if (!exists) throw new NotFoundException('Project not found');
    }

    private toDto(readme: ProjectReadmeEntity | null): ProjectReadmeDto {
        return plainToInstance(
            ProjectReadmeDto,
            {
                content: readme?.content ?? null,
                version: readme?.version ?? 0,
                updatedAt: readme?.createdAt ?? null,
                updatedBy: readme?.author ?? null,
            },
            { excludeExtraneousValues: true },
        );
    }
}
