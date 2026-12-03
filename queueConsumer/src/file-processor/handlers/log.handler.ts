import { Injectable } from '@nestjs/common';
import logger from '../../logger';
import { FileHandler, FileProcessingContext } from './file-handler.interface';
import { LogMetadataService } from './log-metadata.service';

/**
 * `.log` files: NovAtel receiver logs and text logs.
 *
 * The upload has already been validated, so the bytes are fine. A log whose
 * messages cannot be read is still a log people want to download: it stays
 * healthy, only without topics.
 */
@Injectable()
export class LogHandler implements FileHandler {
    constructor(private readonly logMetadataService: LogMetadataService) {}

    canHandle(filename: string): boolean {
        return filename.toLowerCase().endsWith('.log');
    }

    async process(context: FileProcessingContext): Promise<void> {
        const { primaryFile, filePath } = context;
        try {
            await this.logMetadataService.extractFromLocalFile(
                filePath,
                primaryFile,
            );
        } catch (error) {
            logger.warn(
                `Could not read the messages of ${primaryFile.filename}, keeping it without topics: ${String(error)}`,
            );
        }
    }
}
