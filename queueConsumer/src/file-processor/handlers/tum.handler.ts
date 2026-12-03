import { Injectable } from '@nestjs/common';
import logger from '../../logger';
import { readTumRecordingTimesFromFile } from '../helper/tum-recording-times';
import { applyRecordingTimes } from './abstract-metadata.service';
import { FileHandler, FileProcessingContext } from './file-handler.interface';

/**
 * Reads the recording window of a TUM trajectory from the first and the last
 * pose, so that the file shows its recording time like a bag does. Files
 * whose timestamps are not Unix time keep their upload time.
 */
@Injectable()
export class TumHandler implements FileHandler {
    canHandle(filename: string): boolean {
        return filename.endsWith('.tum');
    }

    async process(context: FileProcessingContext): Promise<void> {
        const { primaryFile, filePath } = context;
        try {
            applyRecordingTimes(
                primaryFile,
                await readTumRecordingTimesFromFile(filePath),
            );
        } catch (error) {
            // the window is a nicety: the file itself is fine without it
            logger.warn(
                `Could not read the recording window of ${primaryFile.filename}: ${String(error)}`,
            );
        }
    }
}
