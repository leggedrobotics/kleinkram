import { FileType } from '@kleinkram/shared';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { MagicNumberValidator } from '../src/file-processor/helper/magic-number.validator';
import { gpsTimeFrame, heartbeatFrame } from './sbp-fixtures';

// The queue consumer logger ships to Loki, keep it out of unit tests.
jest.mock('../src/logger', () => ({
    /* eslint-disable-next-line @typescript-eslint/naming-convention */
    __esModule: true,
    default: { warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const PNG_HEADER = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);

describe('Document and image file validation', () => {
    let directory: string;

    const validate = async (
        content: Buffer | string,
        type: FileType,
    ): Promise<{ valid: boolean; error?: string }> => {
        const filePath = path.join(directory, `${type}-${String(Date.now())}`);
        await fs.writeFile(filePath, content);
        return MagicNumberValidator.validate(filePath, type);
    };

    beforeAll(async () => {
        directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kk-documents-'));
    });

    afterAll(async () => {
        await fs.rm(directory, { recursive: true, force: true });
    });

    it('should accept a file that starts with the PDF header', async () => {
        expect(await validate('%PDF-1.7\n%âãÏÓ\n', FileType.PDF)).toEqual({
            valid: true,
        });
    });

    it('should reject a PDF without the PDF header', async () => {
        const result = await validate('<html>not a pdf</html>', FileType.PDF);
        expect(result.valid).toBe(false);
    });

    it('should accept a PNG and reject a PNG renamed from JPEG', async () => {
        const png = await validate(PNG_HEADER, FileType.PNG);
        const renamed = await validate(
            Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
            FileType.PNG,
        );
        expect(png.valid).toBe(true);
        expect(renamed.valid).toBe(false);
    });

    it('should accept a JPEG by its start-of-image marker', async () => {
        const jpeg = await validate(
            Buffer.from([0xff, 0xd8, 0xff, 0xdb]),
            FileType.JPEG,
        );
        expect(jpeg.valid).toBe(true);
    });

    it('should accept a WebP and reject another RIFF container', async () => {
        const webp = Buffer.concat([
            Buffer.from('RIFF'),
            Buffer.from([0x24, 0, 0, 0]),
            Buffer.from('WEBPVP8 '),
        ]);
        const wave = Buffer.concat([
            Buffer.from('RIFF'),
            Buffer.from([0x24, 0, 0, 0]),
            Buffer.from('WAVEfmt '),
        ]);
        const result = await validate(webp, FileType.WEBP);
        expect(result.valid).toBe(true);
        expect(await validate(wave, FileType.WEBP)).toEqual({
            valid: false,
            error: 'WEBP validation failed: no WebP header',
        });
    });

    it('should accept an SVG after an XML declaration and a comment', async () => {
        const svg =
            '<?xml version="1.0"?>\n<!-- plot -->\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>';
        expect(await validate(svg, FileType.SVG)).toEqual({ valid: true });
    });

    it('if an SVG has no svg element, should reject it', async () => {
        expect(await validate('<html><body/></html>', FileType.SVG)).toEqual({
            valid: false,
            error: 'SVG validation failed: no <svg> element at the start',
        });
    });

    it('if an SVG is binary, should reject it as not plain text', async () => {
        const result = await validate(PNG_HEADER, FileType.SVG);
        expect(result.error).toBe(
            'SVG validation failed: the file is not plain text',
        );
    });

    it('should accept an SBP log that starts mid-frame', async () => {
        const frame = gpsTimeFrame(2343, 216_743_000);
        const content = Buffer.concat([
            frame.subarray(7),
            heartbeatFrame(),
            frame,
        ]);
        expect(await validate(content, FileType.SBP)).toEqual({ valid: true });
    });

    it('if an SBP log is empty, should reject it', async () => {
        expect(await validate(Buffer.alloc(0), FileType.SBP)).toEqual({
            valid: false,
            error: 'File is empty',
        });
    });

    it('if an SBP log has no frame with a valid CRC, should reject it', async () => {
        const frame = heartbeatFrame();
        frame[frame.length - 1] ^= 0xff;
        const result = await validate(
            Buffer.concat([frame, Buffer.from('U'.repeat(100))]),
            FileType.SBP,
        );
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(
            /^SBP validation failed: no valid SBP frame/,
        );
    });
});
