import { parse as parseMessageDefer } from '@foxglove/rosmsg';
import { MessageReader as Ros1Reader } from '@foxglove/rosmsg-serialization';
import { MessageReader as CdrReader } from '@foxglove/rosmsg2-serialization';
import { UniversalHttpReader } from '@kleinkram/shared';
import initSqlJs, { Database } from 'sql.js';
// The WebAssembly that matches the installed sql.js. A copy from a CDN
// pinned to another version fails to instantiate against this glue.
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { decompressFrame } from './decompress';
import { DecodingStrategy } from './index';
import {
    LogMessage,
    MessageSink,
    OpenProgress,
    ReadOptions,
    STANDARD_ROS2_DEFINITIONS,
    YieldBudget,
} from './utilities';

export class Db3Strategy extends DecodingStrategy {
    private db: Database | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private definitions = new Map<string, any>(); // key: topic_type
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private decoders = new Map<string, any>(); // key: topic_type

    async init(
        httpReader: UniversalHttpReader,
        onProgress?: OpenProgress,
    ): Promise<void> {
        // sql.js requires the whole file in memory
        const data = await readWhole(httpReader, onProgress);

        const SQL = await initSqlJs({
            // sql.js default; required by @types/sql.js >= 1.16
            useOldExtensionFunctions: true,
            // The WebAssembly of the installed sql.js; another version's
            // does not match its glue code.
            locateFile: () => sqlWasmUrl,
        });

        this.db = new SQL.Database(data);

        // rosbag2 from Iron on stores each topic type's definition in
        // `message_definitions`; older files have none, and the decoder
        // falls back to STANDARD_ROS2_DEFINITIONS.
        this.loadDefinitions(
            "SELECT topic_type AS name, encoded_message_definition AS data FROM message_definitions WHERE encoding = 'ros2msg'",
        );
        // Files written by other tools may keep them in `schemas`
        this.loadDefinitions('SELECT name, data FROM schemas');
    }

    /** Parse the definitions a query returns as `name` and `data` rows. */
    private loadDefinitions(query: string): void {
        if (!this.db) return;
        let statement;
        try {
            statement = this.db.prepare(query);
        } catch {
            // The table does not exist in this file
            return;
        }
        while (statement.step()) {
            const row = statement.getAsObject();
            const name = row.name as string;
            const definition = row.data as string;
            if (!name || !definition || this.definitions.has(name)) continue;
            try {
                this.definitions.set(
                    name,
                    parseMessageDefer(definition, { ros2: true }),
                );
            } catch (error) {
                console.warn(
                    `Failed to parse the definition of ${name}`,
                    error,
                );
            }
        }
        statement.free();
    }

    async getMessages(
        topic: string,
        limit = 10,
        onMessage?: (message: LogMessage) => void,
        signal?: AbortSignal,
        startTime?: bigint,
        options: ReadOptions = {},
    ): Promise<LogMessage[]> {
        if (!this.db) return [];
        const keepEvery = Math.max(1, Math.floor(options.stride ?? 1));

        // Find topic_id
        const topicStmt = this.db.prepare(
            'SELECT id, type, serialization_format FROM topics WHERE name = :name',
        );
        // eslint-disable-next-line @typescript-eslint/naming-convention
        topicStmt.bind({ ':name': topic });

        if (!topicStmt.step()) {
            topicStmt.free();
            return [];
        }

        const topicRow = topicStmt.getAsObject();
        const topicId = topicRow.id;
        const topicType = topicRow.type as string;
        const serializationFormat = topicRow.serialization_format as string;
        topicStmt.free();

        // Check for compression column in messages table
        let compressionCol: string | null = null;
        try {
            const tableInfoStmt = this.db.prepare(
                "PRAGMA table_info('messages')",
            );
            while (tableInfoStmt.step()) {
                const row = tableInfoStmt.getAsObject();
                if (row.name === 'compression_format') {
                    compressionCol = 'compression_format';
                    break;
                } else if (row.name === 'compression') {
                    compressionCol = 'compression';
                    break;
                }
            }
            tableInfoStmt.free();
        } catch {
            // Ignore error
        }

        // Prepare query
        let query = `SELECT CAST(timestamp AS TEXT) as timestamp_str, data`;
        if (compressionCol) {
            query += `, ${compressionCol} as compression`;
        }
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        query += ` FROM messages WHERE topic_id = ${topicId}`;

        if (startTime !== undefined) {
            // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
            query += ` AND timestamp >= ${startTime}`;
        }
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        query += ` ORDER BY timestamp ASC LIMIT ${limit * keepEvery}`;

        const stmt = this.db.prepare(query);
        const msgs = new MessageSink(onMessage);
        const budget = new YieldBudget();
        let seen = 0;

        while (stmt.step()) {
            if (signal?.aborted) break;
            if (msgs.length >= limit) break;
            if (seen++ % keepEvery !== 0) continue;
            const row = stmt.getAsObject();
            const timestamp = BigInt(row.timestamp_str as string);
            // Rows come in time order from the topic's start, so the count
            // is the position unless the read started part-way
            const index = startTime === undefined ? seen - 1 : undefined;
            let data = row.data as Uint8Array;

            // Handle decompression
            if (compressionCol && row.compression) {
                const compression = row.compression as string;
                try {
                    if (compression === 'zstd' || compression === 'lz4') {
                        data = decompressFrame(compression, data);
                    }
                } catch (error) {
                    console.warn(
                        `Failed to decompress message with format ${compression}`,
                        error,
                    );
                }
            }

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const decoded =
                (await this.tryDecode(topicType, serializationFormat, data)) ??
                data;

            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            const messageObject = { logTime: timestamp, index, data: decoded };
            msgs.push(messageObject);
            await budget.yieldIfNeeded();
        }
        stmt.free();
        return msgs.collected;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private tryDecode(type: string, format: string, data: Uint8Array): any {
        // Check cache first
        if (this.decoders.has(type)) {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access
            return this.decoders.get(type).readMessage(data);
        }

        // If not in cache, check definitions or standard definitions
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        let defs = this.definitions.get(type);

        if (!defs && STANDARD_ROS2_DEFINITIONS[type]) {
            try {
                defs = parseMessageDefer(STANDARD_ROS2_DEFINITIONS[type], {
                    ros2: true,
                });
                this.definitions.set(type, defs);
            } catch (error) {
                console.warn(
                    `Failed to parse standard definition for ${type}`,
                    error,
                );
            }
        }

        if (defs) {
            let decoder;

            if (
                ['cdr', 'cdr_le', 'cdr_be', 'ros2', 'ros2msg'].includes(format)
            ) {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                decoder = new CdrReader(defs);
            } else if (['ros1', 'ros1msg'].includes(format)) {
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                decoder = new Ros1Reader(defs);
            } else {
                // Default to CDR for DB3
                // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
                decoder = new CdrReader(defs);
            }

            this.decoders.set(type, decoder);
            return decoder.readMessage(data);
        }

        return undefined;
    }
    override getSchema(): string {
        if (!this.db) return '';
        const stmt = this.db.prepare(
            "SELECT sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL",
        );
        const schemas: string[] = [];
        while (stmt.step()) {
            schemas.push(stmt.getAsObject().sql as string);
        }
        stmt.free();
        return schemas.join(';\n\n');
    }
}

/** Size of the range requests a `.db3` is downloaded in. */
const READ_CHUNK_BYTES = 8 * 1024 * 1024;
/** Range requests in flight at once. */
const READ_PARALLEL = 4;

/**
 * Download the whole file in chunks, reporting the bytes received, so the
 * preview can say how far a large `.db3` is.
 */
async function readWhole(
    reader: UniversalHttpReader,
    onProgress?: OpenProgress,
): Promise<Uint8Array> {
    const total = reader.sizeBytes;
    const data = new Uint8Array(total);
    let loaded = 0;
    onProgress?.(0, total);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < total) {
            const offset = next;
            const length = Math.min(READ_CHUNK_BYTES, total - offset);
            next += length;
            // Exactly these bytes: `read` would add read-ahead that overlaps the
            // next chunk, and cache what is only needed once.
            const chunk = await reader.readExact(
                BigInt(offset),
                BigInt(length),
            );
            data.set(chunk.subarray(0, length), offset);
            loaded += length;
            onProgress?.(loaded, total);
        }
    };
    await Promise.all(Array.from({ length: READ_PARALLEL }, () => worker()));
    return data;
}
