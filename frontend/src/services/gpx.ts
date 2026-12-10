import type { GeoPoint } from 'src/components/inspect-file/viewers/common/geo';

export interface GpxPoint extends GeoPoint {
    /** Elevation in meters. */
    ele?: number;
    /** Milliseconds since the epoch. */
    time?: number;
}

export interface Gpx {
    /** Track points, then route points, in file order. */
    points: GpxPoint[];
    waypoints: number;
}

const toNumber = (value: string | null | undefined): number | undefined => {
    if (value === null || value === undefined || value.trim() === '') {
        return undefined;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
};

function readPoint(element: Element): GpxPoint | undefined {
    const lat = toNumber(element.getAttribute('lat'));
    const lon = toNumber(element.getAttribute('lon'));
    if (lat === undefined || lon === undefined) return undefined;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
    const ele = toNumber(element.querySelector('ele')?.textContent);
    const timeText = element.querySelector('time')?.textContent;
    const time = timeText ? Date.parse(timeText) : NaN;
    return {
        lat,
        lon,
        ...(ele === undefined ? {} : { ele }),
        ...(Number.isNaN(time) ? {} : { time }),
    };
}

/**
 * Reads a GPX 1.0 or 1.1 document. The XML parser neither runs scripts nor
 * fetches external entities, so the file can be untrusted. GPX has no use
 * for a DTD, and internal entities can expand a small file a thousandfold.
 */
export function parseGpx(xml: string): Gpx | undefined {
    if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) return undefined;
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror')) {
        return undefined;
    }
    const read = (tag: string): GpxPoint[] =>
        [...document.querySelectorAll(tag)].flatMap((element) => {
            const point = readPoint(element);
            return point ? [point] : [];
        });
    const track = read('trkpt');
    const points = track.length > 0 ? track : read('rtept');
    const waypoints = read('wpt');
    return {
        points: points.length > 0 ? points : waypoints,
        waypoints: waypoints.length,
    };
}
