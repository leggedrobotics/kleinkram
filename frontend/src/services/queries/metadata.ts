import type {
    MetadataTypeDto,
    MetadataTypesDto,
} from '@kleinkram/api-dto/types/metadata/metadata.dto';
import { AxiosResponse } from 'axios';
import axios from 'src/api/axios';

export const getMetadataTypes = async (): Promise<MetadataTypeDto[]> => {
    // The endpoint is paginated (100 by default); callers expect every type.
    const response: AxiosResponse<MetadataTypesDto> = await axios.get(
        '/metadata-types',
        { params: { take: 10_000 } },
    );
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    return response.data.data ?? [];
};

/** All metadata fields of one project. */
export const getProjectMetadataTypes = async (
    projectUUID: string,
): Promise<MetadataTypeDto[]> => {
    const response = await axios.get<MetadataTypeDto[]>(
        `/projects/${projectUUID}/metadata-types`,
    );
    return response.data;
};
