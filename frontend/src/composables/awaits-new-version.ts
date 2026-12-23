import { FileState } from '@kleinkram/shared';

interface VersionState {
    versionNumber: number;
    state: FileState;
}

/**
 * True while the file has a version that will replace the current one: an
 * upload or restore still in transfer, or a confirmed version the worker has
 * not read yet. The worker makes it current once read, or marks it failed.
 */
export function awaitsNewVersion(
    file:
        | {
              versionNumber?: number;
              pendingVersion?: VersionState | null;
              versions?: VersionState[];
          }
        | undefined,
): boolean {
    if (!file) return false;
    if (file.pendingVersion) return true;
    const current = file.versionNumber ?? 0;
    return (file.versions ?? []).some(
        (version) =>
            version.state === FileState.OK && version.versionNumber > current,
    );
}
