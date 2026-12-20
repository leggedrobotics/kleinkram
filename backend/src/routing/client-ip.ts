import { Request } from 'express';
import { isIP } from 'node:net';

/** Longest address stored; an IPv6 address with a zone fits easily. */
const MAX_IP_LENGTH = 64;

/**
 * The address of the client that sent the request. Behind a reverse proxy it
 * is only the client's if `TRUST_PROXY` names the proxy; otherwise it is the
 * proxy's own address.
 */
export const clientIp = (request: Pick<Request, 'ip'>): string | null => {
    const ip = request.ip;
    if (ip === undefined || ip === '') return null;
    // a dual-stack socket reports IPv4 clients as `::ffff:192.0.2.1`
    const plain = ip.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
    // `request.ip` repeats an `X-Forwarded-For` entry as sent, which need not
    // be an address; an IPv6 address may carry a zone (`fe80::1%eth0`)
    if (isIP(plain.replace(/%.*$/, '')) === 0) return null;
    return plain.slice(0, MAX_IP_LENGTH);
};

/** The prefix a host usually owns whole, as the rate limit counts it. */
const IPV6_CLIENT_PREFIX = 64;

/**
 * Text Postgres can read as an IPv6 address once the zone is cut off. Stored
 * addresses come from `clientIp`, so they are valid, but `inet` has no zones.
 */
const IPV6_TEXT = '^[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*$';

/**
 * An SQL condition on `column`, the address of an earlier request, that holds
 * if it came from the same client as `ip`. An IPv6 host picks addresses from
 * its whole /64 at will, so the /64 is the client, as for the rate limit; an
 * IPv4 address is a client of its own.
 */
export const sameClientCondition = (
    column: string,
    ip: string | null,
): { sql: string; parameters: Record<string, string> } => {
    if (ip === null) return { sql: `${column} IS NULL`, parameters: {} };
    const bare = ip.replace(/%.*$/, '');
    if (isIP(bare) !== 6) {
        return { sql: `${column} = :clientIp`, parameters: { clientIp: ip } };
    }
    const address = `split_part(${column}, '%', 1)`;
    // the CASE keeps Postgres from casting text that is no IPv6 address
    return {
        sql: `CASE WHEN ${address} ~ :ipv6Text THEN CAST(${address} AS inet) <<= network(set_masklen(CAST(:clientIp AS inet), ${String(IPV6_CLIENT_PREFIX)})) ELSE false END`,
        parameters: { clientIp: bare, ipv6Text: IPV6_TEXT },
    };
};
