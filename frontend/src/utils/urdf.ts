/**
 * Reads the structure of a URDF robot description (as published on
 * `/robot_description`) so it can be shown as a kinematic tree.
 */

export interface UrdfJoint {
    name: string;
    type: string;
    parent: string;
    child: string;
}

export interface UrdfTreeRow {
    link: string;
    /** Box-drawing guides in front of the link, e.g. `│  ├─ `. */
    guide: string;
    /** The joint that attaches this link to its parent; absent for roots. */
    joint?: UrdfJoint;
    geometry: string;
}

export interface UrdfSummary {
    robotName: string;
    linkCount: number;
    jointCount: number;
    /** Joint count per type, without `fixed`, e.g. `{ continuous: 4 }`. */
    movableJoints: Record<string, number>;
    materialCount: number;
    meshCount: number;
    rows: UrdfTreeRow[];
}

const childElements = (parent: Element, tag: string): Element[] =>
    [...parent.children].filter((element) => element.tagName === tag);

const formatNumbers = (value: string | null, separator: string): string =>
    (value ?? '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => {
            const number = Number(part);
            return Number.isFinite(number)
                ? String(Number(number.toFixed(3)))
                : part;
        })
        .join(separator);

const describeGeometry = (link: Element): string => {
    const geometry = childElements(link, 'visual')[0]?.querySelector(
        ':scope > geometry > *',
    );
    if (!geometry) return '';
    switch (geometry.tagName) {
        case 'box': {
            return `box ${formatNumbers(geometry.getAttribute('size'), '×')}`;
        }
        case 'cylinder': {
            return `cylinder r ${formatNumbers(geometry.getAttribute('radius'), ' ')}`;
        }
        case 'sphere': {
            return `sphere r ${formatNumbers(geometry.getAttribute('radius'), ' ')}`;
        }
        case 'mesh': {
            return 'mesh';
        }
        default: {
            return geometry.tagName;
        }
    }
};

/** Deepest level that still gets its own indentation in the tree. */
const MAX_GUIDE_DEPTH = 24;

/**
 * Counts material definitions: the named ones under `<robot>` and the ones
 * defined inline in a `<visual>` (with a colour or texture). A `<material>`
 * that only names a material defined elsewhere is a reference, not a new one.
 */
const countMaterials = (robot: Element): number => {
    const named = new Set<string>();
    let unnamed = 0;
    for (const material of robot.querySelectorAll('material')) {
        const isDefinition =
            material.parentElement === robot ||
            material.querySelector(':scope > color, :scope > texture') !== null;
        if (!isDefinition) continue;
        const name = material.getAttribute('name');
        if (name) named.add(name);
        else unnamed++;
    }
    return named.size + unnamed;
};

/**
 * Returns `undefined` when the text is not a URDF document (no `<robot>` root
 * or not well-formed XML).
 */
export function parseUrdf(xml: string): UrdfSummary | undefined {
    if (typeof DOMParser === 'undefined') return undefined;
    const trimmed = xml.trim();
    if (!trimmed.startsWith('<') || !trimmed.includes('<robot')) {
        return undefined;
    }

    const parsed = new DOMParser().parseFromString(trimmed, 'application/xml');
    const robot = parsed.documentElement;
    if (
        robot.tagName !== 'robot' ||
        parsed.querySelector('parsererror') !== null
    ) {
        return undefined;
    }

    const links = childElements(robot, 'link');
    const linkNames = links.map((link) => link.getAttribute('name') ?? '');
    const geometryOf = new Map(
        links.map((link) => [
            link.getAttribute('name') ?? '',
            describeGeometry(link),
        ]),
    );

    const joints: UrdfJoint[] = childElements(robot, 'joint').map((joint) => ({
        name: joint.getAttribute('name') ?? '',
        type: joint.getAttribute('type') ?? '',
        parent: childElements(joint, 'parent')[0]?.getAttribute('link') ?? '',
        child: childElements(joint, 'child')[0]?.getAttribute('link') ?? '',
    }));

    const movableJoints: Record<string, number> = {};
    for (const joint of joints) {
        if (joint.type === 'fixed') continue;
        movableJoints[joint.type] = (movableJoints[joint.type] ?? 0) + 1;
    }

    const jointsByParent = new Map<string, UrdfJoint[]>();
    for (const joint of joints) {
        const siblings = jointsByParent.get(joint.parent) ?? [];
        siblings.push(joint);
        jointsByParent.set(joint.parent, siblings);
    }
    const childLinks = new Set(joints.map((joint) => joint.child));

    // Iterative depth-first walk: a long chain of links must not exhaust the
    // call stack, and the guides stop growing past MAX_GUIDE_DEPTH levels.
    const rows: UrdfTreeRow[] = [];
    const visited = new Set<string>();
    interface Pending {
        link: string;
        joint?: UrdfJoint;
        guide: string;
        childPrefix: string;
    }
    const walk = (root: string): void => {
        const stack: Pending[] = [{ link: root, guide: '', childPrefix: '' }];
        while (stack.length > 0) {
            const next = stack.pop();
            if (!next || visited.has(next.link)) continue; // cycle in a malformed URDF
            visited.add(next.link);
            rows.push({
                link: next.link,
                guide: next.guide,
                ...(next.joint ? { joint: next.joint } : {}),
                geometry: geometryOf.get(next.link) ?? '',
            });
            const children = jointsByParent.get(next.link) ?? [];
            const prefix =
                next.childPrefix.length >= MAX_GUIDE_DEPTH * 3
                    ? next.childPrefix.slice(0, MAX_GUIDE_DEPTH * 3)
                    : next.childPrefix;
            // Pushed in reverse so the first child is visited first.
            for (let index = children.length - 1; index >= 0; index--) {
                const child = children[index];
                if (!child) continue;
                const last = index === children.length - 1;
                stack.push({
                    link: child.child,
                    joint: child,
                    guide: prefix + (last ? '└─ ' : '├─ '),
                    childPrefix: prefix + (last ? ' '.repeat(3) : '│  '),
                });
            }
        }
    };

    for (const root of linkNames.filter((name) => !childLinks.has(name))) {
        walk(root);
    }
    // Links only reachable through a cycle still get listed.
    for (const name of linkNames) walk(name);

    const meshes = new Set(
        [...robot.querySelectorAll('mesh')].map(
            (mesh) => mesh.getAttribute('filename') ?? '',
        ),
    );

    return {
        robotName: robot.getAttribute('name') ?? '',
        linkCount: links.length,
        jointCount: joints.length,
        movableJoints,
        materialCount: countMaterials(robot),
        meshCount: meshes.size,
        rows,
    };
}

export type XmlTokenKind =
    'punct' | 'tag' | 'attr' | 'value' | 'comment' | 'text';

export interface XmlToken {
    kind: XmlTokenKind;
    text: string;
}

const XML_TOKEN =
    /<!--.*?-->|<\/?[?!]?[\w:.-]+|\/?>|\?>|[\w:.-]+(?=\s*=)|"[^"]*"|'[^']*'/g;

/** Splits one line of formatted XML into tokens for syntax colouring. */
export function tokenizeXmlLine(line: string): XmlToken[] {
    const tokens: XmlToken[] = [];
    let last = 0;
    for (const match of line.matchAll(XML_TOKEN)) {
        const text = match[0];
        const index = match.index;
        if (index > last) {
            tokens.push({ kind: 'text', text: line.slice(last, index) });
        }
        if (text.startsWith('<!--')) {
            tokens.push({ kind: 'comment', text });
        } else if (text.startsWith('<')) {
            const name = /^<\/?[?!]?/.exec(text)?.[0] ?? '<';
            tokens.push(
                { kind: 'punct', text: name },
                { kind: 'tag', text: text.slice(name.length) },
            );
        } else if (text.endsWith('>')) {
            tokens.push({ kind: 'punct', text });
        } else if (text.startsWith('"') || text.startsWith("'")) {
            tokens.push({ kind: 'value', text });
        } else {
            tokens.push({ kind: 'attr', text });
        }
        last = index + text.length;
    }
    if (last < line.length) {
        tokens.push({ kind: 'text', text: line.slice(last) });
    }
    return tokens;
}
