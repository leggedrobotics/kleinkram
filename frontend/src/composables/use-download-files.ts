import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import { Dialog, Notify } from 'quasar';
import ConfirmBrowserDownloadsDialog from 'src/dialogs/confirm-browser-downloads-dialog.vue';
import {
    canSaveToFolder,
    DownloadProgress,
    DownloadResult,
    kleinDownloadCommand,
    saveFilesToFolder,
    startBrowserDownloads,
} from 'src/services/download-files';
import { formatSize } from 'src/services/general-formatting';
import { Ref, ref } from 'vue';

/** Larger selections ask first when every file becomes a browser download */
const CONFIRM_BROWSER_DOWNLOADS_ABOVE = 10;

const escapeHtml = (text: string): string =>
    text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');

const plural = (count: number, noun: string): string =>
    `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

const confirmBrowserDownloads = (files: FileWithTopicDto[]): Promise<boolean> =>
    new Promise((resolve) => {
        Dialog.create({
            component: ConfirmBrowserDownloadsDialog,
            componentProps: {
                count: files.length,
                command: kleinDownloadCommand(files),
            },
        })
            .onOk(() => {
                resolve(true);
            })
            .onCancel(() => {
                resolve(false);
            });
    });

/**
 * A toast that stays until the download ends and offers to cancel it. The
 * page stays usable, and the toast outlives the selection it was started
 * from.
 */
function showProgressToast(
    files: FileWithTopicDto[],
    toFolder: boolean,
    onCancel: () => void,
): { update: (progress: DownloadProgress) => void; close: () => void } {
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    let dismissed = false;
    const notification = Notify.create({
        group: false,
        timeout: 0,
        position: 'bottom',
        color: 'grey-10',
        classes: 'download-toast',
        html: true,
        message: 'Preparing download',
        actions: [
            {
                label: 'Cancel',
                color: 'blue-3',
                handler: (): void => {
                    dismissed = true;
                    onCancel();
                },
            },
        ],
        onDismiss: (): void => {
            dismissed = true;
        },
    });

    const close = (): void => {
        if (dismissed) return;
        dismissed = true;
        notification();
    };

    const update = (progress: DownloadProgress): void => {
        if (dismissed) return;

        const position = `${String(progress.index + 1)} of ${String(progress.total)}`;
        let fraction: number;
        let detail: string;
        if (toFolder) {
            const doneBytes = files
                .slice(0, progress.index)
                .reduce((sum, file) => sum + file.size, 0);
            const written = progress.bytesWritten ?? 0;
            fraction = totalBytes > 0 ? (doneBytes + written) / totalBytes : 0;
            detail = `${escapeHtml(progress.filename)} · ${formatSize(written, 1000, 1)} / ${formatSize(progress.bytesTotal ?? 0, 1000, 1)}`;
        } else {
            fraction = progress.index / progress.total;
            detail = "Progress is shown in your browser's downloads.";
        }
        const percent = Math.min(100, Math.round(fraction * 100));
        notification({
            message: toFolder
                ? `Downloading ${position}`
                : `Starting download ${position}`,
            caption: `<div class="download-toast__detail">${detail}</div><div class="download-toast__bar"><div style="width: ${String(percent)}%"></div></div>`,
        });
    };

    return { update, close };
}

function showResult(
    result: DownloadResult,
    total: number,
    toFolder: boolean,
): void {
    const verb = toFolder ? 'downloaded' : 'started';
    if (result.cancelled) {
        Notify.create({
            message: 'Download cancelled',
            caption: `${String(result.succeeded)} of ${plural(total, 'file')} ${verb}`,
            color: 'grey-10',
            position: 'bottom',
            timeout: 4000,
        });
        return;
    }
    if (result.failed.length === 0) {
        Notify.create({
            message: toFolder
                ? `${plural(total, 'file')} downloaded`
                : `${plural(total, 'download')} started`,
            color: 'positive',
            position: 'bottom',
            timeout: 3000,
        });
        return;
    }
    Notify.create({
        message: `${String(result.succeeded)} of ${plural(total, 'file')} ${verb}`,
        caption: `Failed: ${result.failed.join(', ')}`,
        color: result.succeeded === 0 ? 'negative' : 'warning',
        textColor: result.succeeded === 0 ? 'white' : 'black',
        position: 'bottom',
        timeout: 0,
        actions: [{ icon: 'sym_o_close', color: 'inherit' }],
    });
}

/**
 * Downloads several files. Browsers with a folder picker stream them into a
 * folder of the user's choice; the others start one browser download per
 * file.
 */
export function useDownloadFiles(): {
    downloading: Readonly<Ref<boolean>>;
    download: (files: FileWithTopicDto[]) => Promise<void>;
} {
    const downloading = ref(false);

    const download = async (files: FileWithTopicDto[]): Promise<void> => {
        if (downloading.value || files.length === 0) return;
        const toFolder = canSaveToFolder();
        if (
            !toFolder &&
            files.length > CONFIRM_BROWSER_DOWNLOADS_ABOVE &&
            !(await confirmBrowserDownloads(files))
        ) {
            return;
        }

        downloading.value = true;
        const controller = new AbortController();
        let toast: ReturnType<typeof showProgressToast> | undefined;
        const reportProgress = (progress: DownloadProgress): void => {
            // the toast appears once a folder is picked, not behind the picker
            toast ??= showProgressToast(files, toFolder, () => {
                controller.abort();
            });
            toast.update(progress);
        };

        try {
            const result = toFolder
                ? await saveFilesToFolder(
                      files,
                      reportProgress,
                      controller.signal,
                  )
                : await startBrowserDownloads(
                      files,
                      reportProgress,
                      controller.signal,
                  );
            toast?.close();
            if (result !== undefined)
                showResult(result, files.length, toFolder);
        } catch (error: unknown) {
            toast?.close();
            Notify.create({
                message: `Error downloading files: ${error instanceof Error ? error.message : String(error)}`,
                color: 'negative',
                position: 'bottom',
                timeout: 4000,
            });
        } finally {
            downloading.value = false;
        }
    };

    return { downloading, download };
}
