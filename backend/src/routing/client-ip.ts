import { Request } from 'express';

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
    return plain.slice(0, MAX_IP_LENGTH);
};
