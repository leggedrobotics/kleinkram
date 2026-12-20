import type {
    LichtblickTokenDto,
    LichtblickTokenRequestDto,
} from '@kleinkram/api-dto/types/lichtblick/lichtblick-token.dto';
import axios from 'src/api/axios';

/** A token for the Lichtblick layout API, valid for the mission's project. */
export const getLichtblickToken = async (
    missionUuid: string,
): Promise<LichtblickTokenDto> => {
    const body: LichtblickTokenRequestDto = { missionUuid };
    const response = await axios.post<LichtblickTokenDto>(
        'lichtblick/token',
        body,
    );
    return response.data;
};
