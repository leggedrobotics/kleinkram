/**
 * Reads the parts of an MCAP file that failed from the error the worker
 * stored when ingesting it. The messages come from `McapIndexedReader` of
 * `@mcap/core`, which checks the file in a fixed order: the magic and header
 * at the start, then the footer and magic at the end, then the summary and
 * index, then the chunks. It appends `[library=…]` once the header has been
 * read, so that tag tells a damaged start from a damaged end.
 */

export type McapCheckStatus = 'ok' | 'failed' | 'unchecked';

export interface McapCheck {
    label: string;
    status: McapCheckStatus;
    value: string;
    detail: string;
}

const LIBRARY_TAG = /\[library=([^\]]*)]/;

const ok = (label: string, value: string, detail: string): McapCheck => ({
    label,
    status: 'ok',
    value,
    detail,
});

const failed = (label: string, value: string, detail: string): McapCheck => ({
    label,
    status: 'failed',
    value,
    detail,
});

const unchecked = (label: string, detail: string): McapCheck => ({
    label,
    status: 'unchecked',
    value: 'Not checked',
    detail,
});

const HEADER = 'File header';
const END = 'End of file';
const INDEX = 'Index and chunks';
const WRITER = 'Written by';

const diagnoseHeader = (message: string): McapCheck | undefined => {
    if (message.includes('Expected MCAP magic'))
        return failed(
            HEADER,
            'Not an MCAP file',
            "the first 8 bytes don't match",
        );
    if (/Unable to read header|after parsing header/.test(message))
        return failed(HEADER, 'Damaged', 'the header record cannot be read');
    return undefined;
};

const diagnoseEnd = (message: string): McapCheck => {
    if (message.includes('too small to be valid MCAP'))
        return failed(END, 'Cut off', 'the file ends right after the header');
    if (message.includes('Expected MCAP magic'))
        return failed(END, 'Cut off', "the last 8 bytes aren't the MCAP magic");
    if (/Unable to read footer|after parsing footer/.test(message))
        return failed(END, 'Damaged', 'the footer record cannot be read');
    return ok(END, 'Valid', 'footer and closing magic');
};

const diagnoseIndex = (message: string): McapCheck | undefined => {
    if (message.includes('File is not indexed'))
        return failed(INDEX, 'No index', 'written without a summary section');
    if (/summary CRC|DataEnd|index section|Statistics record/.test(message))
        return failed(INDEX, 'Damaged', 'the summary section is inconsistent');
    if (
        /chunk|message index|Unsupported compression|Metadata data|Attachment data/i.test(
            message,
        )
    )
        return failed(INDEX, 'Chunk damaged', 'a chunk fails its check');
    return undefined;
};

/**
 * The four checks shown for a corrupted MCAP file, or undefined when the
 * error does not say which part of the file failed.
 */
export const diagnoseMcapError = (
    stateComment: string | null | undefined,
): McapCheck[] | undefined => {
    if (!stateComment) return undefined;
    const library = LIBRARY_TAG.exec(stateComment);

    if (library === null) {
        const header = diagnoseHeader(stateComment);
        if (header === undefined) return undefined;
        return [
            header,
            unchecked(END, 'needs a valid header'),
            unchecked(INDEX, 'needs a valid header'),
            {
                label: WRITER,
                status: 'unchecked',
                value: 'Unknown',
                detail: 'stored in the header',
            },
        ];
    }

    const libraryName = library[1] ?? '';
    const writer = ok(
        WRITER,
        libraryName === '' ? 'not set' : libraryName,
        'from the file header',
    );
    const header = ok(HEADER, 'Valid', 'MCAP magic and header record');
    const end = diagnoseEnd(stateComment);
    if (end.status === 'failed')
        return [
            header,
            end,
            unchecked(INDEX, 'needs a valid end of file'),
            writer,
        ];

    const index = diagnoseIndex(stateComment);
    if (index === undefined) return undefined;
    return [header, end, index, writer];
};
