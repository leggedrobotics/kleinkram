import { ProjectReadmeDto, UpdateProjectReadmeDto } from '@kleinkram/api-dto';
import {
    ProjectEntity,
    ProjectReadmeEntity,
    UserEntity,
} from '@kleinkram/backend-common';
import {
    ConflictException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { QueryFailedError, Repository } from 'typeorm';

const README_CHANGED_MESSAGE =
    'The README was changed by someone else in the meantime';

/** Concurrent saves without a base version retry on the next version. */
const MAX_ATTEMPTS = 5;

const isUniqueViolation = (error: unknown): boolean =>
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === '23505';

@Injectable()
export class ProjectReadmeService {
    constructor(
        @InjectRepository(ProjectReadmeEntity)
        private readonly readmeRepository: Repository<ProjectReadmeEntity>,
        @InjectRepository(ProjectEntity)
        private readonly projectRepository: Repository<ProjectEntity>,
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
                return this.toDto(
                    await this.readmeRepository.save(
                        this.readmeRepository.create({
                            project: { uuid: projectUuid },
                            version: latest + 1,
                            content,
                            author,
                        }),
                    ),
                );
            } catch (error: unknown) {
                // someone else saved this version first
                if (!isUniqueViolation(error)) throw error;
                if (baseVersion !== undefined) break;
            }
        }
        throw new ConflictException(README_CHANGED_MESSAGE);
    }

    async remove(projectUuid: string): Promise<void> {
        await this.assertProjectExists(projectUuid);
        await this.readmeRepository.softDelete({
            project: { uuid: projectUuid },
        });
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
