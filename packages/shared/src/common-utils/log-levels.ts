import { isWallClockRecordingMs } from './recording-window';

/** Severity of a line in a text log, most severe first. */
export type LogLevel = 'FATAL' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';

const LEVEL_ALIASES: ReadonlyMap<string, LogLevel> = new Map([
    ['FATAL', 'FATAL'],
    ['CRITICAL', 'FATAL'],
    ['CRIT', 'FATAL'],
    ['ERROR', 'ERROR'],
    ['ERR', 'ERROR'],
    ['WARNING', 'WARN'],
    ['WARN', 'WARN'],
    ['INFO', 'INFO'],
    ['NOTICE', 'INFO'],
    ['DEBUG', 'DEBUG'],
    ['TRACE', 'DEBUG'],
]);

const GLOG_LEVELS: Record<string, LogLevel> = {
    F: 'FATAL',
    E: 'ERROR',
    W: 'WARN',
    I: 'INFO',
};

/** Where loggers put the level; past this it is part of the message. */
const LEVEL_SEARCH_CHARACTERS = 120;

/**
 * An uppercase keyword standing alone (`ERROR:`, `| WARN |`, `- INFO -`),
 * or any case in brackets (`[error]`, `[Warning]`).
 */
const UPPERCASE_LEVEL =
    /(?:^|[\s[(<|:,-])(FATAL|CRITICAL|CRIT|ERROR|ERR|WARNING|WARN|INFO|NOTICE|DEBUG|TRACE)(?=[\s\]):|,>-]|$)/;
const BRACKETED_LEVEL =
    /\[\s*(fatal|critical|crit|error|err|warning|warn|info|notice|debug|trace)\s*\]/i;
/** glog / ROS C++: `E1203 12:32:55.104 ...` */
const GLOG_PREFIX = /^([FEWI])\d{4} \d{2}:\d{2}:\d{2}/;
/** NovAtel Inertial Explorer: `_MSG_ Converted IMU data`, `_WARNING_ ...` */
const UNDERSCORE_PREFIX =
    /^_(MSG|FATAL|ERROR|WARNING|WARN|INFO|DEBUG)_(?=\s|$)/;

/** The level a single line announces, if any. */
export const detectLineLevel = (line: string): LogLevel | undefined => {
    const glog = GLOG_PREFIX.exec(line);
    if (glog?.[1]) return GLOG_LEVELS[glog[1]];
    const underscore = UNDERSCORE_PREFIX.exec(line)?.[1];
    if (underscore === 'MSG') return 'INFO';
    if (underscore !== undefined) return LEVEL_ALIASES.get(underscore);

    // The first marker wins: in `[error] could not enable DEBUG` the level is
    // the bracket, the uppercase word is part of the message.
    const head = line.slice(0, LEVEL_SEARCH_CHARACTERS);
    const uppercase = UPPERCASE_LEVEL.exec(head);
    const bracketed = BRACKETED_LEVEL.exec(head);
    const first =
        uppercase && bracketed
            ? uppercase.index <= bracketed.index
                ? uppercase
                : bracketed
            : (uppercase ?? bracketed);
    const keyword = first?.[1]?.toUpperCase();
    return keyword === undefined ? undefined : LEVEL_ALIASES.get(keyword);
};

/** A line opening a new entry starts with a timestamp (`2024-12-03`, `[12:00`). */
// A date or clock (`2024-12-03`, `13:12:05`) or ROS seconds (`[1733231525.1]`)
const STARTS_WITH_TIMESTAMP = /^\[?(?:\d{2,4}[-/.:]\d|\d{10}(?:\.\d+)?\])/;

/**
 * Levels for a list of lines. A line without a level of its own that does not
 * start a new entry with a timestamp, such as a traceback, belongs to the
 * entry above and takes its level, so filtering for errors keeps the traceback
 * with the error. Blank lines do too: chained Python tracebacks separate their
 * parts with one.
 */
export const detectLineLevels = (lines: string[]): (LogLevel | undefined)[] => {
    const levels: (LogLevel | undefined)[] = [];
    let previous: LogLevel | undefined;
    for (const line of lines) {
        let level = detectLineLevel(line);
        if (level === undefined && !STARTS_WITH_TIMESTAMP.test(line))
            level = previous;
        levels.push(level);
        previous = level;
    }
    return levels;
};

/** Color codes terminal loggers write into `.log` files. */
export const ANSI_ESCAPE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;

/** Topic a text log entry without a level of its own is stored under. */
export const NO_LEVEL_TOPIC = 'no level';

/** Levels in the order a log page lists them, most severe first. */
export const LOG_LEVEL_ORDER: readonly string[] = [
    'FATAL',
    'ERROR',
    'WARN',
    'INFO',
    'DEBUG',
    NO_LEVEL_TOPIC,
];

/** One line of a text log, placed in its entry. */
export interface LogLine {
    /** Level of the entry the line belongs to. */
    level: LogLevel | undefined;
    /** The line opens an entry; otherwise it continues the one above. */
    startsEntry: boolean;
}

/**
 * Groups the lines of a text log into entries, line by line, with the same
 * rule as {@link detectLineLevels}: a line with a level or a leading
 * timestamp opens an entry, any other line (a traceback, a blank line)
 * continues the entry above. Logs without levels have no entries to
 * continue, so there every non-blank line is an entry of its own.
 *
 * Ingestion counts entries with it and the log page lists them, so the
 * numbers in the table and the entries a row shows agree.
 */
export class LogEntryReader {
    private previous: LogLevel | undefined;
    private hasEntry = false;

    next(line: string): LogLine {
        const own = detectLineLevel(line);
        const timestamped = STARTS_WITH_TIMESTAMP.test(line);
        const blank = line.trim() === '';
        const startsEntry =
            own !== undefined ||
            timestamped ||
            (!blank && (!this.hasEntry || this.previous === undefined));
        const level = startsEntry ? own : this.previous;
        if (startsEntry) this.hasEntry = true;
        this.previous = level;
        return { level, startsEntry };
    }
}

/** The topic a log entry of `level` is stored under. */
export const logLevelTopic = (level: LogLevel | undefined): string =>
    level ?? NO_LEVEL_TOPIC;

/** Where loggers put the timestamp; past this it is part of the message. */
const TIMESTAMP_SEARCH_CHARACTERS = 64;

/** `2024-12-03 13:12:05.123`, `2024-12-03T13:12:05,123+01:00`, `2024/12/03 …` */
const DATE_TIME =
    /(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?\s?(Z|[+-]\d{2}:?\d{2})?/;
/** ROS: `[1733231525.123456789]` or `[ INFO] [1733231525.123]` */
const UNIX_SECONDS = /\[(\d{10})(?:\.(\d{1,9}))?\]/;

const fraction = (digits: string | undefined): number =>
    digits === undefined ? 0 : Number(`0.${digits}`) * 1000;

const zoneOffsetMs = (zone: string | undefined): number => {
    if (zone === undefined || zone === 'Z') return 0;
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    const hours = Number(digits.slice(0, 2));
    const minutes = Number(digits.slice(2, 4));
    return sign * (hours * 60 + minutes) * 60_000;
};

/**
 * Unix time in milliseconds of the timestamp an entry starts with, if any.
 *
 * Understands a calendar date with a time (ISO 8601 and its common variants)
 * and the Unix seconds ROS loggers print in brackets. A date without a time
 * zone is read as UTC: the log does not say where it was written. Times
 * before 2000 or after 2100 are taken for something else, such as a counter.
 */
export const parseLogTimestamp = (line: string): number | undefined => {
    const head = line.slice(0, TIMESTAMP_SEARCH_CHARACTERS);
    let time: number | undefined;
    const date = DATE_TIME.exec(head);
    if (date) {
        const [, year, month, day, hour, minute, second, ms, zone] = date;
        time =
            Date.UTC(
                Number(year),
                Number(month) - 1,
                Number(day),
                Number(hour),
                Number(minute),
                Number(second),
            ) +
            fraction(ms) -
            zoneOffsetMs(zone);
    } else {
        const unix = UNIX_SECONDS.exec(head);
        if (unix) time = Number(unix[1]) * 1000 + fraction(unix[2]);
    }
    if (time === undefined || !Number.isFinite(time)) return undefined;
    if (!isWallClockRecordingMs(time)) return undefined;
    return Math.floor(time);
};
