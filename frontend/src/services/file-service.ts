import {
    AbortMultipartUploadCommand,
    CompleteMultipartUploadCommand,
    CreateMultipartUploadCommand,
    S3Client,
    UploadPartCommand,
} from '@aws-sdk/client-s3';
import type { TemporaryFileAccessesDto } from '@kleinkram/api-dto/types/file/access.dto';
import type { FileWithTopicDto } from '@kleinkram/api-dto/types/file/file.dto';
import {
    FlatMissionDto,
    MissionDto,
} from '@kleinkram/api-dto/types/mission/mission.dto';
import type { ProjectDto } from '@kleinkram/api-dto/types/project/base-project.dto';
import {
    MAX_FILES_PER_UPLOAD_REQUEST,
    SUPPORTED_FILE_EXTENSIONS,
} from '@kleinkram/shared';
import {
    getFileNameValidationError,
    isValidFileName,
} from '@kleinkram/validation/frontend';
import { QueryClient } from '@tanstack/vue-query';
import { AxiosError } from 'axios';
import pLimit from 'p-limit';
import { Dialog, throttle } from 'quasar';
import SparkMD5 from 'spark-md5';
import RenameFilesDialog from 'src/components/rename-files-dialog.vue';
import ExistingFilesDialog from 'src/dialogs/existing-files-dialog.vue';
import {
    CLOCK_OUT_OF_SYNC_MESSAGE,
    isClockSkewError,
} from 'src/services/clock-skew';
import { getErrorMessage } from 'src/services/error-handling';
import {
    cancelUploads,
    confirmUpload,
    importFromDrive as createDrive,
    generateTemporaryCredentials,
} from 'src/services/mutations/file';
import { notify } from 'src/services/notify';
import { existsFile } from 'src/services/queries/file';
import { ref, Ref } from 'vue';
import ENV from '../environment';

// Type definitions for API error responses
interface FileErrorItem {
    filename: string;
    error: string;
}

interface ValidationErrorResponse {
    message: string;
    errors: FileErrorItem[];
}

function isValidationErrorResponse(
    data: unknown,
): data is ValidationErrorResponse {
    return (
        typeof data === 'object' &&
        data !== null &&
        'message' in data &&
        'errors' in data &&
        Array.isArray((data as ValidationErrorResponse).errors)
    );
}

const RETRY_DELAY_MS = 2000;
/** rides out about two minutes without a connection */
const REQUEST_ATTEMPTS = 60;
const CONFIRM_ATTEMPTS = 10;

/** A request that did not reach the server or that the server failed on */
const isTransientError = (error: unknown): boolean => {
    if (!(error instanceof AxiosError)) return false;
    const status = error.response?.status;
    return (
        status === undefined ||
        status >= 500 ||
        status === 408 ||
        status === 429
    );
};

async function withRetries<T>(
    request: () => Promise<T>,
    attempts: number,
    isRetryable: (error: unknown) => boolean = () => true,
): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request();
        } catch (error: unknown) {
            if (attempt >= attempts || !isRetryable(error)) throw error;
            console.error(`Attempt ${String(attempt)} failed:`, error);
            await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        }
    }
}

/**
 * Ends a reservation the client gave up on. Until then the version stays
 * UPLOADING and blocks every new upload of the file.
 */
async function cancelUpload(
    uploadUuid: string,
    missionUuid: string,
): Promise<void> {
    try {
        await withRetries(
            () => cancelUploads([uploadUuid], missionUuid),
            CONFIRM_ATTEMPTS,
            isTransientError,
        );
    } catch (error: unknown) {
        console.error('Cancel of upload failed:', error);
    }
}

const confirmDialog = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    event.returnValue = ''; // This triggers the generic browser dialog.
};

export const createFileAction = async (
    selectedMission: FlatMissionDto | undefined,
    selectedProject: ProjectDto | undefined,
    files: File[],
    queryClient: QueryClient,
    uploadingFiles: Ref<Record<string, Record<string, string>>>,
    injectedFiles: Ref<FileWithTopicDto[]>,
): Promise<void> => {
    if (selectedMission === undefined) {
        notify.error('No mission selected');
        return;
    } else if (selectedProject === undefined) {
        notify.error('No project selected');
        return;
    }

    window.addEventListener('beforeunload', confirmDialog);

    return _createFileAction(
        selectedMission,
        selectedProject,
        files,
        queryClient,
        uploadingFiles,
        injectedFiles,
    ).finally(() => {
        window.removeEventListener('beforeunload', confirmDialog);
    });
};

const VALID_EXTENSIONS = SUPPORTED_FILE_EXTENSIONS;

const VALID_EXTENSION_SET = new Set(VALID_EXTENSIONS);

const isValidFileTypeFilter = (filename: string): boolean => {
    const lastDotIndex = filename.lastIndexOf('.');
    // Check for no extension or hidden files (e.g., .gitignore)
    if (lastDotIndex <= 0) {
        return false;
    }
    const extension = filename.slice(Math.max(0, lastDotIndex)).toLowerCase();
    return VALID_EXTENSION_SET.has(extension);
};

const invalidFileTypeMessage = `Invalid file type. Only ${VALID_EXTENSIONS.join(
    ', ',
)} files are allowed.`;

const hasValidFileSize = (file: File): boolean => {
    const maxSizeInBytes = 50 * 1024 * 1024 * 1024;
    return file.size <= maxSizeInBytes && file.size > 0;
};

const isValidNameFilter = (filename: string): boolean =>
    isValidFileName(filename);

type ExistingFilesChoice =
    'cancel' | 'skip' | 'new-version' | { renames: Record<string, string> };

const askAboutExistingFiles = async (
    files: FileErrorItem[],
): Promise<ExistingFilesChoice> => {
    const choice = await new Promise<ExistingFilesChoice | 'rename'>(
        (resolve) => {
            Dialog.create({
                component: ExistingFilesDialog,
                componentProps: { filenames: files.map((f) => f.filename) },
            })
                .onOk(resolve)
                .onCancel(() => {
                    resolve('cancel');
                });
        },
    );
    if (choice !== 'rename') return choice;
    return new Promise<ExistingFilesChoice>((resolve) => {
        Dialog.create({
            component: RenameFilesDialog,
            componentProps: {
                title: 'Rename files',
                message: 'The names are taken in this mission.',
                invalidFiles: files.map(({ filename }) => ({
                    filename,
                    error: '',
                })),
                // the names are checked again with the retry that follows
                action: () => Promise.resolve(),
            },
        })
            .onOk((renames: Record<string, string>) => {
                resolve({ renames });
            })
            .onCancel(() => {
                resolve('cancel');
            });
    });
};

// eslint-disable-next-line complexity
async function _createFileAction(
    selectedMission: FlatMissionDto,
    selectedProject: ProjectDto,
    files: File[],
    queryClient: QueryClient,
    uploadingFiles: Ref<Record<string, Record<string, string>>>,
    injectedFiles: Ref<FileWithTopicDto[]>,
): Promise<void> {
    if (files.length === 0) {
        notify.error('No file or URL provided');
        return;
    }

    // read before reserving versions, which only a cancel releases again
    let s3Endpoint: string;
    try {
        s3Endpoint = ENV.S3_ENDPOINT;
    } catch (error: unknown) {
        console.error(error);
        notify.error(
            'Uploads are not set up on this server. Contact your admin.',
        );
        return;
    }

    const validFiles = files.filter(
        (file) => isValidFileTypeFilter(file.name) && hasValidFileSize(file),
    );

    ////////////////////////////////////////////////////////////////////////////
    // Display Warning for Invalid Files
    ////////////////////////////////////////////////////////////////////////////
    const invalidFiles = files.filter(
        (file) =>
            !isValidFileTypeFilter(file.name) ||
            !isValidNameFilter(file.name) ||
            !hasValidFileSize(file),
    );

    if (invalidFiles.length > 0) {
        const errorMessages: string[] = invalidFiles.map((file) => {
            const errors: string[] = [];

            // Check errors in order of precedence; the name rules of
            // `packages/validation/src/filename.validation.ts` count the
            // length without the extension
            if (isValidFileTypeFilter(file.name)) {
                const nameError = getFileNameValidationError(file.name);
                if (nameError !== undefined) errors.push(nameError);
            } else {
                errors.push(invalidFileTypeMessage);
            }

            if (!hasValidFileSize(file)) {
                const fileSize = file.size;

                if (fileSize === 0) {
                    errors.push(
                        `File is empty. Please select a file larger than 0 bytes.`,
                    );
                } else {
                    errors.push(
                        `File is too large. Maximum size 50 GB for bigger files, please use the CLI tool.`,
                    );
                }
            }

            return `<b>${file.name}</b>: ${errors.join('; ')}`;
        });

        notify.error(errorMessages.join('<br>'), {
            group: false,
            caption: `Upload of ${String(invalidFiles.length)} file(s) failed:`,
            html: true,
        });
    }

    if (validFiles.length > MAX_FILES_PER_UPLOAD_REQUEST) {
        notify.error(
            `Too many files to upload (${validFiles.length.toString()}). Upload at most ${MAX_FILES_PER_UPLOAD_REQUEST.toString()} files at once, or use the CLI.`,
        );
        return;
    }

    let fileItems = validFiles.map((file) => ({
        file,
        virtualName: file.name,
    }));

    let temporaryCredentials: TemporaryFileAccessesDto | undefined;
    let newVersion = false;

    while (!temporaryCredentials) {
        const filenames = fileItems.map((item) => item.virtualName);
        const fileSizes = fileItems.map((item) => item.file.size);
        try {
            temporaryCredentials = await generateTemporaryCredentials({
                filenames,
                missionUUID: selectedMission.uuid,
                fileSizes,
                newVersion,
            });
        } catch (error: unknown) {
            let handled = false;
            // Handle 400 Bad Request for validation errors (e.g., invalid filenames)
            if (error instanceof AxiosError && error.response?.status === 400) {
                const responseData: unknown = error.response.data;
                if (
                    isValidationErrorResponse(responseData) &&
                    responseData.message === 'Validation failed'
                ) {
                    try {
                        // the dialog retries with the new names itself and
                        // stays open (showing the errors) until it succeeds
                        temporaryCredentials = await new Promise(
                            (resolve, reject) => {
                                let retried:
                                    TemporaryFileAccessesDto | undefined;
                                Dialog.create({
                                    component: RenameFilesDialog,
                                    componentProps: {
                                        invalidFiles: responseData.errors,
                                        action: async (
                                            renameMap: Record<string, string>,
                                        ) => {
                                            const names = fileItems.map(
                                                (item) =>
                                                    renameMap[
                                                        item.virtualName
                                                    ] ?? item.virtualName,
                                            );
                                            retried =
                                                await generateTemporaryCredentials(
                                                    {
                                                        filenames: names,
                                                        missionUUID:
                                                            selectedMission.uuid,
                                                        fileSizes,
                                                        newVersion,
                                                    },
                                                );
                                            for (const [
                                                index,
                                                item,
                                            ] of fileItems.entries()) {
                                                item.virtualName =
                                                    names[index] ??
                                                    item.virtualName;
                                            }
                                        },
                                    },
                                })
                                    .onOk(() => {
                                        if (retried) resolve(retried);
                                        else reject(new Error('No retry'));
                                    })
                                    .onCancel(reject);
                            },
                        );
                        handled = true;
                    } catch {
                        // the user closed the dialog instead of renaming
                        notify.info('Upload canceled');
                        return;
                    }
                }
            }

            // Handle 409 Conflict for files that already exist
            if (error instanceof AxiosError && error.response?.status === 409) {
                const responseData: unknown = error.response.data;
                if (isValidationErrorResponse(responseData)) {
                    const existing = responseData.errors;
                    if (
                        !newVersion &&
                        existing.every((f) => f.error === 'File already exists')
                    ) {
                        const choice = await askAboutExistingFiles(existing);
                        if (choice === 'cancel') return;
                        if (choice === 'new-version') newVersion = true;
                        if (choice === 'skip') {
                            const skipped = new Set(
                                existing.map((f) => f.filename),
                            );
                            fileItems = fileItems.filter(
                                (item) => !skipped.has(item.virtualName),
                            );
                            if (fileItems.length === 0) return;
                        }
                        if (typeof choice === 'object') {
                            for (const item of fileItems) {
                                item.virtualName =
                                    choice.renames[item.virtualName] ??
                                    item.virtualName;
                            }
                        }
                        continue;
                    }
                    notify.error(
                        `Upload failed: ${existing
                            .map((f) => `${f.filename}: ${f.error}`)
                            .join(', ')}`,
                    );
                    return;
                } else {
                    notify.error(
                        `Upload failed: One or more files already exist in this mission.`,
                    );
                    return;
                }
            }

            if (!handled) {
                console.error('error', error);
                let errorMessage = '';
                if (error instanceof Error) {
                    errorMessage = error.message;
                }
                let message = `Upload failed: ${errorMessage}`;

                if (error instanceof AxiosError) {
                    switch (error.response?.status) {
                        case 403: {
                            message = `Upload failed: You do not have the necessary permissions.`;

                            break;
                        }
                        case 507: {
                            message = `Upload failed: Insufficient storage space on the server. Please free up space before trying again.`;

                            break;
                        }
                        case 400: {
                            const responseData: unknown = error.response.data;
                            message =
                                isValidationErrorResponse(responseData) &&
                                responseData.message
                                    ? `Upload failed: ${responseData.message}`
                                    : `Upload failed: ${JSON.stringify(responseData)}`;

                            break;
                        }
                        // No default
                    }
                }

                notify.error(message);
                return;
            }
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!temporaryCredentials) {
        return;
    }

    // reset query key isUploading
    await queryClient.invalidateQueries({
        queryKey: ['isUploading'],
    });

    notify.success("Upload started, don't close the tab");

    uploadingFiles.value = fileItems.map(
        (item) => item.virtualName,
    ) as unknown as Record<string, Record<string, string>>;

    await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'files',
    });

    // Not awaited: invalidateQueries resolves only once the lists have loaded
    // again, and the upload slot would stay idle until then. One reload every
    // few seconds is enough to show progress.
    const invalidateFileLists = throttle(
        () => void queryClient.invalidateQueries({ queryKey: ['files'] }),
        2500,
        true,
    );
    const limit = pLimit(5);
    let failedUploads = 0;

    await Promise.all(
        temporaryCredentials.data.map(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            async (accessResp: any, index: number) => {
                const fileItem = fileItems[index];
                if (!fileItem) return;
                const file = fileItem.file;

                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                const accessCredentials = accessResp.accessCredentials;
                if (accessCredentials === null) {
                    notify.error(
                        `Upload of file ${file.name} failed: Does the file already exist?`,
                    );
                    return;
                }

                const s3Client = new S3Client({
                    endpoint: s3Endpoint,
                    forcePathStyle: true,
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                    region: accessCredentials.region ?? 'us-east-1',
                    // Workaround for https://github.com/aws/aws-sdk-js-v3/issues/6834
                    requestChecksumCalculation: 'WHEN_REQUIRED',
                    credentials: {
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                        accessKeyId: accessCredentials.accessKey,
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                        secretAccessKey: accessCredentials.secretKey,
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                        sessionToken: accessCredentials.sessionToken,
                    },
                });

                const newFileUpload = {
                    name: fileItem.virtualName,
                    size: file.size,
                    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                    fileUUID: accessResp.fileUUID,
                    missionUuid: selectedMission.uuid,
                } as unknown as FileWithTopicDto;
                // prettier-ignore
                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                const objectKey: string = accessResp.objectKey ?? accessResp.fileUUID;
                // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
                const createOnly = accessCredentials.createOnly === true;
                const newFileUploadReference = ref(newFileUpload);
                // @ts-ignore
                injectedFiles.value.push(newFileUploadReference);

                return limit(async () => {
                    try {
                        const md5Hash = await uploadFileMultipart(
                            file,
                            {
                                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                                bucket: accessResp.bucket,
                                key: objectKey,
                                // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                                uploadUuid: accessResp.fileUUID,
                                createOnly,
                            },
                            s3Client,
                            newFileUploadReference,
                        );

                        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
                        const uploadUuid: string = accessResp.fileUUID;
                        try {
                            return await withRetries(
                                () => confirmUpload(uploadUuid, md5Hash),
                                CONFIRM_ATTEMPTS,
                                isTransientError,
                            );
                        } catch (error: unknown) {
                            await cancelUpload(
                                uploadUuid,
                                selectedMission.uuid,
                            );
                            throw error;
                        }
                    } catch (error: unknown) {
                        failedUploads++;
                        newFileUploadReference.value.canceled = true;
                        notify.error(
                            `Upload of file ${file.name} failed: ${
                                isClockSkewError(error)
                                    ? CLOCK_OUT_OF_SYNC_MESSAGE
                                    : getErrorMessage(error)
                            }`,
                        );
                    } finally {
                        invalidateFileLists();
                    }
                    return;
                });
            },
        ),
    );

    // the invalidation below covers the end state of the batch
    invalidateFileLists.cancel();

    // each failed file already has its own message
    if (failedUploads === 0)
        notify.success(`Files for mission ${selectedMission.name} uploaded`);
    await queryClient.invalidateQueries({
        predicate: (query) =>
            (query.queryKey[0] === 'files' &&
                query.queryKey[1] === selectedMission.uuid) ||
            // a new version changes a file that may be cached
            query.queryKey[0] === 'file' ||
            (query.queryKey[0] === 'mission' &&
                query.queryKey[1] === selectedMission.uuid) ||
            (query.queryKey[0] === 'missions' &&
                query.queryKey[1] === selectedProject.uuid) ||
            (query.queryKey[0] === 'projects' &&
                query.queryKey[1] === selectedProject.uuid),
    });
}

/**
 * Import files from Google Drive.
 *
 * @param selectedMission the mission to import the files into
 * @param driveUrl the URL of the Google Drive folder to import
 */
export async function driveUpload(
    selectedMission: MissionDto | undefined,
    driveUrl: Ref<string>,
): Promise<boolean> {
    // abort if no mission is selected
    if (selectedMission === undefined) return false;

    return await createDrive(selectedMission.uuid, driveUrl.value)
        .then(() => true)
        .catch((error: unknown) => {
            let errorMessage = '';
            if (error instanceof Error) {
                errorMessage = error.message;
            }

            if (error instanceof AxiosError && error.response?.data) {
                const serverMessage = (
                    error.response.data as { message?: string }
                ).message;
                if (serverMessage) {
                    errorMessage = serverMessage;
                    if (
                        errorMessage.includes(
                            'Google Drive Folder ingestion requires',
                        )
                    ) {
                        errorMessage =
                            'Uploading from a Google Drive folder requires a service account';
                    }
                }
            }

            notify.error(`Upload failed: ${errorMessage}`, { html: true });
            return false;
        });
}

/**
 * Uploads `file` to `key`. With `createOnly`, the credentials can only create
 * the object, so its completion is sent with `If-None-Match: *`.
 */
async function uploadFileMultipart(
    file: File,
    {
        bucket,
        key,
        uploadUuid,
        createOnly,
    }: { bucket: string; key: string; uploadUuid: string; createOnly: boolean },
    s3Client: S3Client,
    newFileUpload: Ref<FileWithTopicDto>,
): Promise<string> {
    let uploadId: string | undefined;
    try {
        const createMultipartUploadCommand = new CreateMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
        });
        const { UploadId: _uploadID } = await s3Client.send(
            createMultipartUploadCommand,
        );
        uploadId = _uploadID;

        const partSize = 50 * 1024 * 1024; // 50 MB per part
        const parts = [];
        const spark = new SparkMD5.ArrayBuffer();
        for (
            let partNumber = 1, start = 0;
            start < file.size;
            partNumber++, start += partSize
        ) {
            if ((partNumber - 1) % 20 === 0) {
                const { exists } = await withRetries(
                    () => existsFile(uploadUuid),
                    REQUEST_ATTEMPTS,
                    isTransientError,
                );
                if (!exists) {
                    throw new Error('Upload was canceled');
                }
            }
            const end = Math.min(start + partSize, file.size);
            const partBlob = file.slice(start, end);

            const partBuffer = await partBlob.arrayBuffer();
            spark.append(partBuffer);

            const uploadPartCommand = new UploadPartCommand({
                Bucket: bucket,
                Key: key,
                PartNumber: partNumber,
                UploadId: uploadId,
                Body: partBlob,
            });
            const { ETag } = await withRetries(
                () => s3Client.send(uploadPartCommand),
                REQUEST_ATTEMPTS,
            );
            newFileUpload.value.uploaded =
                (newFileUpload.value.uploaded ?? 0) + partBlob.size;
            parts.push({ PartNumber: partNumber, ETag });
        }

        // Step 3: Complete Multipart Upload
        const completeMultipartUploadCommand =
            new CompleteMultipartUploadCommand({
                Bucket: bucket,
                Key: key,
                UploadId: uploadId,
                MultipartUpload: { Parts: parts },
                ...(createOnly ? { IfNoneMatch: '*' } : {}),
            });
        const finalMD5 = btoa(spark.end(true));
        // eslint-disable-next-line no-console
        console.log('Final MD5:', finalMD5);
        await s3Client.send(completeMultipartUploadCommand);
        return finalMD5;
    } catch (error) {
        console.error('Multipart upload failed:', error);
        newFileUpload.value.canceled = true;

        // Step 4 (Optional): Abort Multipart Upload
        if (uploadId !== undefined) {
            const abortMultipartUploadCommand = new AbortMultipartUploadCommand(
                {
                    Bucket: bucket,
                    Key: key,
                    UploadId: uploadId,
                },
            );
            // fails for the same reason as the upload (e.g. a skewed clock);
            // that must not skip the cancel below
            try {
                await s3Client.send(abortMultipartUploadCommand);
                // eslint-disable-next-line no-console
                console.log('Multipart upload aborted.');
            } catch (abortError) {
                console.error('Abort of multipart upload failed:', abortError);
            }
        }

        await cancelUpload(
            // @ts-ignore
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            newFileUpload.value.fileUUID,
            // @ts-ignore
            // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
            newFileUpload.value.missionUuid ?? '',
        );
        throw error;
    }
}
