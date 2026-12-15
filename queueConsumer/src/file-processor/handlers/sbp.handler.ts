import { Injectable } from '@nestjs/common';
import logger from '../../logger';
import { FileHandler, FileProcessingContext } from './file-handler.interface';
import { SbpMetadataService } from './sbp-metadata.service';

/**
 * `.sbp` files: Swift Binary Protocol receiver logs.
 *
 * The upload has already been validated to hold SBP frames. A log whose
 * messages cannot be read is still a log people want to download: it stays
 * healthy, only without topics.
 */
@Injectable()
export class SbpHandler implements FileHandler {
    constructor(private readonly sbpMetadataService: SbpMetadataService) {}

    canHandle(filename: string): boolean {
        return filename.toLowerCase().endsWith('.sbp');
    }

    async process(context: FileProcessingContext): Promise<void> {
        const { primaryFile, filePath } = context;
        try {
            await this.sbpMetadataService.extractFromLocalFile(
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
