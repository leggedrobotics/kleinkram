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
