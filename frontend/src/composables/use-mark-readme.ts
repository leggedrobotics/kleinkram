import { useQueryClient } from '@tanstack/vue-query';
import { getDialogErrorMessage } from 'src/services/error-handling';
import { setMissionReadmeFile } from 'src/services/mutations/mission';
import { notify } from 'src/services/notify';

/**
 * Chooses the file a mission shows as its README and refreshes what shows
 * it. With null, README.md is the README again.
 */
export function useMarkReadme(): (
    missionUuid: string,
    fileUuid: string | null,
    filename: string,
) => Promise<void> {
    const queryClient = useQueryClient();
    return async (missionUuid, fileUuid, filename) => {
        try {
            await setMissionReadmeFile(missionUuid, fileUuid);
        } catch (error: unknown) {
            notify.error(getDialogErrorMessage(error), { error });
            return;
        }
        await Promise.all([
            queryClient.invalidateQueries({
                queryKey: ['mission', missionUuid],
            }),
            queryClient.invalidateQueries({
                queryKey: ['files', missionUuid],
            }),
        ]);
        notify.success(
            fileUuid
                ? `${filename} is shown as the README`
                : 'README.md is shown as the README',
        );
    };
}
