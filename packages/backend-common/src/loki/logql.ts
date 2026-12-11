/**
 * Quotes a value as a LogQL double-quoted string literal.
 *
 * Loki reads these literals with Go's string unquoting, which accepts every
 * escape JSON produces (`\"`, `\\`, `\n`, `\uXXXX`, ...), so a JSON string is
 * also a LogQL string that decodes to the same text.
 */
export function quoteLogQlString(value: string): string {
    return JSON.stringify(value);
}
