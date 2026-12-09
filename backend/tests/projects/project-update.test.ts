import { ProjectEntity, UserEntity } from '@kleinkram/backend-common';
import { DEFAULT_URL, generateAndFetchDatabaseUser } from '../auth/utilities';
import { createProjectUsingPost, getAuthHeaders } from '../utils/api-calls';
import { database } from '../utils/database-utilities';
import { setupDatabaseHooks } from '../utils/test-helpers';

describe('Project update', () => {
    setupDatabaseHooks();

    let admin: UserEntity;
    let projectUuid: string;

    const update = (body: object, uuid = projectUuid): Promise<Response> =>
        fetch(`${DEFAULT_URL}/projects/${uuid}`, {
            method: 'PUT',
            headers: {
                ...getAuthHeaders(admin),
                // eslint-disable-next-line @typescript-eslint/naming-convention
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
        });

    const stored = (): Promise<ProjectEntity> =>
        database
            .getRepository(ProjectEntity)
            .findOneOrFail({ where: { uuid: projectUuid } });

    beforeEach(async () => {
        ({ user: admin } = await generateAndFetchDatabaseUser(
            'internal',
            'admin',
        ));
        projectUuid = await createProjectUsingPost(
            {
                name: 'update_test',
                description: 'original description',
                requiredMetadataTypes: [],
            },
            admin,
        );
    });

    it('should change only the description if the body has no name', async () => {
        const response = await update({ description: 'new description' });

        expect(response.status).toBe(200);
        const project = await stored();
        expect(project.name).toBe('update_test');
        expect(project.description).toBe('new description');
    });

    it('should change only the name if the body has no description', async () => {
        const response = await update({ name: 'renamed_test' });

        expect(response.status).toBe(200);
        const project = await stored();
        expect(project.name).toBe('renamed_test');
        expect(project.description).toBe('original description');
    });

    it('should change only a flag if the body has neither name nor description', async () => {
        const response = await update({ autoConvert: false });

        expect(response.status).toBe(200);
        const project = await stored();
        expect(project.autoConvert).toBe(false);
        expect(project.name).toBe('update_test');
        expect(project.description).toBe('original description');
    });

    it('should leave the project unchanged if the body is empty', async () => {
        const response = await update({});

        expect(response.status).toBe(200);
        const project = await stored();
        expect(project.name).toBe('update_test');
        expect(project.description).toBe('original description');
    });

    it('should reject an empty description', async () => {
        const response = await update({ description: '' });

        expect(response.status).toBe(400);
        const project = await stored();
        expect(project.description).toBe('original description');
    });

    it('should reject a name another project has', async () => {
        await createProjectUsingPost(
            {
                name: 'taken_name',
                description: 'other project',
                requiredMetadataTypes: [],
            },
            admin,
        );

        const response = await update({ name: 'TAKEN_NAME' });

        expect(response.status).toBe(409);
        const project = await stored();
        expect(project.name).toBe('update_test');
    });
});
