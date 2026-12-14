import { IReadable } from '@mcap/core';
import { AdaptiveChunkOptimizer } from './adaptive-chunk-optimizer';

interface CachedBlock {
    offset: bigint;
    data: Uint8Array;
}

export class UniversalHttpReader implements IReadable {
    private url: string;

    private _size: number | undefined;
    private additionalHeaders: Record<string, string>;

    private lastFetchEnd?: bigint;
    private optimizer = new AdaptiveChunkOptimizer();
    private cachedBlocks: CachedBlock[] = [];
    private currentCacheSize = 0;
    private readonly MAX_CACHE_SIZE = 256 * 1024 * 1024; // 256 MB limit
    private activeRequests = new Map<string, Promise<Uint8Array>>();
    private logInterval: ReturnType<typeof setInterval> | null = null;
    private readonly signal: AbortSignal | undefined;

    /**
     * @param options.signal - aborts every request of this reader, e.g.
     *   `AbortSignal.timeout()` to bound how long reading a file may take
     */
    constructor(
        url: string,
        additionalHeaders: Record<string, string> = {},
        options: { signal?: AbortSignal } = {},
    ) {
        this.url = url;
        this.additionalHeaders = additionalHeaders;
        this.signal = options.signal;
    }

    async init(): Promise<void> {
        const response = await fetch(this.url, {
            headers: {
                Range: 'bytes=0-0', // Request only 1 byte to get Content-Range
                ...this.additionalHeaders,
            },
            signal: this.signal,
        });

        if (!response.ok) {
            throw new Error(`Failed to access file: ${response.statusText}`);
        }

        // Check for Content-Range header (206 Partial Content)
        const range = response.headers.get('Content-Range');
        if (range) {
            this._size = Number.parseInt(range.split('/')[1] || '0', 10);
            return;
        }

        // Fallback: If server ignores Range and returns 200, use Content-Length
        const length = response.headers.get('Content-Length');
        if (length) {
            this._size = Number.parseInt(length, 10);
        } else {
            throw new Error('Could not determine file size');
        }
    }

    async size(): Promise<bigint> {
        if (this._size === undefined) await this.init();
        return BigInt(this._size ?? 0);
    }

    get sizeBytes(): number {
        return this._size ?? 0;
    }

    private addToCache(offset: bigint, data: Uint8Array): void {
        const itemSize = data.length;

        // Per-item size limit to prevent memory exhaustion
        if (itemSize > this.MAX_CACHE_SIZE) {
            return;
        }

        // Deduplication
        if (
            this.cachedBlocks.some(
                (b) => b.offset === offset && b.data.length === itemSize,
            )
        ) {
            return;
        }

        this.cachedBlocks.push({ offset, data });
        this.currentCacheSize += itemSize;

        // Prune oldest items if we exceed item count or total memory limit
        while (
            this.cachedBlocks.length > 50 ||
            this.currentCacheSize > this.MAX_CACHE_SIZE
        ) {
            const removed = this.cachedBlocks.shift();
            if (removed) {
                this.currentCacheSize -= removed.data.length;
            }
        }
    }

    prefetch(offset: bigint, length: bigint): void {
        // For prefetch, we might just want to ensure it's in cache or being fetched.
        // We can use the same read logic but ignore the result.
        this.read(offset, length).catch(() => {
            // Ignore prefetch errors
        });
    }

    private async fetchRange(
        offset: bigint,
        length: bigint,
    ): Promise<Uint8Array> {
        const start = Number(offset);
        let end = start + Number(length) - 1;

        // Clamp to file size if known
        if (this._size !== undefined && end >= this._size) {
            end = this._size - 1;
        }

        const startTime = performance.now();

        const response = await fetch(this.url, {
            headers: {
                // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
                Range: `bytes=${start}-${end}`,
                ...this.additionalHeaders,
            },
            signal: this.signal,
        });

        if (!response.ok) {
            throw new Error(`Read failed: ${response.statusText}`);
        }

        const buffer = await response.arrayBuffer();
        const duration = performance.now() - startTime;

        this.optimizer.updateMetrics(buffer.byteLength, duration);

        let data = new Uint8Array(buffer);

        // If server returned 200 OK instead of 206 Partial Content, it returned the whole file
        if (response.status === 200) {
            // Update size if it was unknown
            this._size ??= data.length;

            // Cache the whole file to avoid future full downloads if range isn't supported
            this.addToCache(0n, data);

            // Slice to the requested range
            data = data.subarray(start, start + Number(length));
        }

        return data;
    }

    /**
     * Fetch exactly [offset, offset+length) with no read-ahead.
     *
     * `read` deliberately inflates every request to at least `minChunkSize`,
     * which is right for streaming a file and very wrong for index-driven
     * access: reading an 8 kB message index out of each of 800 chunks would
     * pull 200 MB rather than 6 MB. Callers that already know precisely which
     * bytes they want use this instead.
     *
     * The block cache is still consulted, so a range already covered by a
     * streaming read costs nothing, but results are not cached: these reads
     * are scattered and would evict the blocks that do benefit from caching.
     */
    async readExact(offset: bigint, length: bigint): Promise<Uint8Array> {
        if (length <= 0n) return new Uint8Array(0);

        const end = offset + length;
        const cached = this.cachedBlocks.find(
            (b) =>
                offset >= b.offset && end <= b.offset + BigInt(b.data.length),
        );
        if (cached) {
            const relativeOffset = Number(offset - cached.offset);
            return cached.data.subarray(
                relativeOffset,
                relativeOffset + Number(length),
            );
        }

        // A prefetch already on its way for these bytes is joined rather
        // than repeated.
        for (const [key, active] of this.activeRequests) {
            const [activeOffset = '0', activeLength = '0'] = key.split('-');
            const from = BigInt(activeOffset);
            if (offset < from || end > from + BigInt(activeLength)) continue;
            try {
                const data = await active;
                const relative = Number(offset - from);
                if (data.length >= relative + Number(length)) {
                    return data.subarray(relative, relative + Number(length));
                }
            } catch {
                // Fall through to a request of its own
            }
            break;
        }

        // One retry for a transient failure. Storage answers a canceled or
        // overlapping request with a 5xx under load, and these reads are both
        // numerous and concurrent, so a single blip should not become a
        // visible error. An aborted request is not retried -- the caller
        // meant it.
        try {
            return await this.fetchRange(offset, length);
        } catch (error) {
            if (
                this.signal?.aborted ||
                (error instanceof DOMException && error.name === 'AbortError')
            ) {
                throw error;
            }
            return this.fetchRange(offset, length);
        }
    }

    async read(offset: bigint, length: bigint): Promise<Uint8Array> {
        const end = offset + length;

        // 1. Check if fully covered by a cached block
        const cachedBlock = this.cachedBlocks.find(
            (b) =>
                offset >= b.offset && end <= b.offset + BigInt(b.data.length),
        );

        if (cachedBlock) {
            const relativeOffset = Number(offset - cachedBlock.offset);
            return cachedBlock.data.subarray(
                relativeOffset,
                relativeOffset + Number(length),
            );
        }

        // 2. Check active requests (overlap deduplication)
        for (const [
            activeKey,
            activePromise,
        ] of this.activeRequests.entries()) {
            const [activeOffsetString, activeLengthString] =
                activeKey.split('-');
            const activeOffset = BigInt(activeOffsetString);
            const activeLength = BigInt(activeLengthString);

            if (offset >= activeOffset && end <= activeOffset + activeLength) {
                const data = await activePromise;
                const relativeOffset = Number(offset - activeOffset);

                if (data.length < relativeOffset + Number(length)) {
                    if (
                        this._size !== undefined &&
                        activeOffset + BigInt(data.length) ===
                            BigInt(this._size)
                    ) {
                        const chunk = data.subarray(relativeOffset);
                        this.lastFetchEnd = offset + BigInt(chunk.length);
                        return chunk;
                    }
                    throw new Error(
                        `Fetched shared data smaller than requested and not at EOF: ${String(data.length)} < ${String(relativeOffset + Number(length))} at offset ${String(activeOffset)}`,
                    );
                }

                // After slicing, track the end of what was logically delivered
                this.lastFetchEnd = offset + length;
                return data.subarray(
                    relativeOffset,
                    relativeOffset + Number(length),
                );
            }
        }

        let isSequential = true;
        if (this.lastFetchEnd === undefined) {
            // first request is typically a random access (like reading header/footer for index)
            isSequential = false;
        } else {
            const gap = offset - this.lastFetchEnd;
            // Strict sequential check: gap must be >= -20MB (overlap) and <= 20MB (forward gap).
            // A negative gap up to -20MB means the parser is asking for data slightly behind
            // the end of our last fetch. A >20MB forward skip means random access.
            if (gap < -20n * 1024n * 1024n || gap > 20n * 1024n * 1024n) {
                isSequential = false;
            }
        }

        // 3. Determine fetch size
        const optimalSize = this.optimizer.getOptimalRequestSize(
            Number(length),
            isSequential,
        );
        let fetchLength = BigInt(optimalSize);

        // Clamp fetchLength to file size
        if (
            this._size !== undefined &&
            offset + fetchLength > BigInt(this._size)
        ) {
            fetchLength = BigInt(this._size) - offset;
            if (fetchLength < length) fetchLength = length; // Ensure we at least get what's requested
        }

        // 4. Initiating new request
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        const key = `${offset}-${fetchLength}`;
        if (this.activeRequests.size === 0) {
            this.optimizer.startActivity();
            this.startLogging();
        }

        const promise = this.fetchRange(offset, fetchLength);
        this.activeRequests.set(key, promise);

        promise
            .then((data) => {
                this.activeRequests.delete(key);
                if (this.activeRequests.size === 0) {
                    this.optimizer.stopActivity();
                    this.stopLogging();
                }
                // Add to cache if not already cached as part of a 200 response
                this.addToCache(offset, data);
            })
            .catch(() => {
                this.activeRequests.delete(key);
                if (this.activeRequests.size === 0) {
                    this.optimizer.stopActivity();
                    this.stopLogging();
                }
            });

        const data = await promise;

        // Update tracking only after successful fetch
        this.lastFetchEnd = offset + BigInt(data.length);

        // Return the requested slice
        // The data we got starts at `offset`
        if (data.length < Number(length)) {
            // If we are at the end of the file, it's okay if it's smaller than requested
            if (
                this._size !== undefined &&
                offset + BigInt(data.length) === BigInt(this._size)
            ) {
                return data;
            }

            throw new Error(
                `Fetched data smaller than requested and not at EOF: ${String(data.length)} < ${String(length)} at offset ${String(offset)}`,
            );
        }

        return data.subarray(0, Number(length));
    }

    private startLogging(): void {
        if (this.logInterval) return;
        this.logInterval = setInterval(() => {
            this.optimizer.logStats('Interval');
        }, 10_000);
    }

    private stopLogging(): void {
        if (this.logInterval) {
            clearInterval(this.logInterval);
            this.logInterval = null;
        }
    }
}
