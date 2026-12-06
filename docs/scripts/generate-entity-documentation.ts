import fs from 'node:fs';
import path from 'node:path';
import {
    ClassDeclaration,
    Decorator,
    Node,
    Project,
    PropertyDeclaration,
} from 'ts-morph';

import { fileURLToPath } from 'node:url';

// Configuration
// eslint-disable-next-line @typescript-eslint/naming-convention
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(fs.realpathSync(__dirname), '..'); // Should be 'docs/' root
const ENTITIES_DIR = path.resolve(
    ROOT_DIR,
    '../packages/backend-common/src/entities',
);
const OUTPUT_FILE = path.resolve(
    ROOT_DIR,
    'development/application-structure/database-schema.md',
);

// Load the package's tsconfig so relation types (e.g. `creator: UserEntity`)
// resolve instead of falling back to `any`.
const project = new Project({
    tsConfigFilePath: path.resolve(
        ROOT_DIR,
        '../packages/backend-common/tsconfig.json',
    ),
    skipAddingFilesFromTsConfig: true,
});

// Add source files
project.addSourceFilesAtPaths(`${ENTITIES_DIR}/**/*.entity.ts`);

const RELATIONS = new Set(['ManyToOne', 'OneToMany', 'ManyToMany', 'OneToOne']);

// The Postgres type TypeORM uses when a column names none
const DEFAULT_COLUMN_TYPES: Record<string, string> = {
    string: 'varchar',
    number: 'integer',
    boolean: 'boolean',
    Date: 'timestamp',
};

// Short names the entities use for Postgres types
const TYPE_ALIASES: Record<string, string> = {
    int: 'integer',
    float: 'double precision',
};

// The value of an option in a decorator's options object, as source text
// without quotes, e.g. `jsonb` for `@Column({ type: 'jsonb' })`
function getOption(dec: Decorator, option: string): string | undefined {
    for (const argument of dec.getArguments()) {
        if (!Node.isObjectLiteralExpression(argument)) continue;
        const property = argument.getProperty(option);
        if (!Node.isPropertyAssignment(property)) continue;
        return property
            .getInitializerOrThrow()
            .getText()
            .replaceAll(/^['"]|['"]$/g, '');
    }
    return undefined;
}

function getTypeScriptType(property: PropertyDeclaration): string {
    return property
        .getType()
        .getText()
        .replaceAll(/import\(.*?\)\./g, '')
        .replace(/ \| undefined$/, '');
}

function getColumnDecorator(
    property: PropertyDeclaration,
): Decorator | undefined {
    return property
        .getDecorators()
        .find(
            (dec) =>
                dec.getName().endsWith('Column') &&
                dec.getName() !== 'JoinColumn',
        );
}

function getColumnType(property: PropertyDeclaration): string {
    const tsType = getTypeScriptType(property);
    const dec = getColumnDecorator(property);
    if (!dec) return tsType;

    if (
        getOption(dec, 'generated') === 'uuid' ||
        property.getDecorator('Generated')?.getArguments()[0]?.getText() ===
            "'uuid'"
    ) {
        return 'uuid';
    }

    const firstArgument = dec.getArguments().at(0);
    let type =
        getOption(dec, 'type') ??
        (Node.isStringLiteral(firstArgument)
            ? firstArgument.getLiteralText()
            : undefined);
    type ??= dec.getName().endsWith('DateColumn')
        ? 'timestamp'
        : (DEFAULT_COLUMN_TYPES[tsType] ?? tsType);
    type = TYPE_ALIASES[type] ?? type;

    const length = getOption(dec, 'length');
    const array = getOption(dec, 'array') === 'true' ? '[]' : '';
    return `${type}${length ? `(${length})` : ''}${array}`;
}

function getConstraints(property: PropertyDeclaration): string {
    const relation = property
        .getDecorators()
        .find((dec) => RELATIONS.has(dec.getName()));
    if (relation) {
        const ownsColumn =
            relation.getName() === 'ManyToOne' ||
            (relation.getName() === 'OneToOne' &&
                property.getDecorator('JoinColumn') !== undefined);
        if (!ownsColumn) return relation.getName();
        const reference =
            getOption(relation, 'createForeignKeyConstraints') === 'false'
                ? 'No FK'
                : `FK, On Delete ${getOption(relation, 'onDelete') ?? 'NO ACTION'}`;
        // relations are nullable unless they say otherwise, whether or not
        // the property is optional in TypeScript
        return getOption(relation, 'nullable') === 'false'
            ? `${reference}, Not Null`
            : `${reference}, Nullable`;
    }

    const dec = getColumnDecorator(property);
    if (!dec) return '';

    const constraints: string[] = [];
    if (
        dec.getName().startsWith('Primary') ||
        getOption(dec, 'primary') === 'true'
    ) {
        constraints.push('PK');
    }
    if (getOption(dec, 'unique') === 'true') constraints.push('Unique');
    constraints.push(
        dec.getName() === 'DeleteDateColumn' ||
            getOption(dec, 'nullable') === 'true'
            ? 'Nullable'
            : 'Not Null',
    );
    return constraints.join(', ');
}

// The JSDoc of an entity or column
function getDescription(node: ClassDeclaration | PropertyDeclaration): string {
    return (
        node
            .getJsDocs()
            .map((document) => document.getInnerText())
            .join(' ')
            // `{@link name}` → `name`
            .replaceAll(/\{@link\s+([^}]+)\}/g, '`$1`')
    );
}

// Decorator arguments on one line, so they fit in a table cell
function decoratorArguments(dec: Decorator): string {
    return dec
        .getArguments()
        .map((a) => a.getText())
        .join(', ')
        .replaceAll(/\s+/g, ' ')
        .replaceAll('|', String.raw`\|`);
}

// Helper to get indices
function getIndices(entity: ClassDeclaration): string[] {
    const indices: string[] = [];

    // Class level indices @Index(...)
    const classDecorators = entity
        .getDecorators()
        .filter((d) => d.getName() === 'Index');
    for (const dec of classDecorators) {
        indices.push(`\`@Index(${decoratorArguments(dec)})\``);
    }

    // Property level indices @Index()
    for (const property of entity.getProperties()) {
        const propertyDecorators = property
            .getDecorators()
            .filter((d) => d.getName() === 'Index');
        for (const dec of propertyDecorators) {
            indices.push(
                `Column \`${property.getName()}\`: \`@Index(${decoratorArguments(dec)})\``,
            );
        }
    }

    return indices;
}

function getChecks(entity: ClassDeclaration): string[] {
    return entity
        .getDecorators()
        .filter((d) => d.getName() === 'Check')
        .map((dec) => `\`@Check(${decoratorArguments(dec)})\``);
}

// Helper to slugify anchor links (simple version matching VitePress/GitHub)
function slugify(text: string): string {
    return text
        .toLowerCase()
        .replaceAll(/\s+/g, '-')
        .replaceAll(/[^\w-]/g, '');
}

// eslint-disable-next-line complexity
function generateMarkdown(entities: ClassDeclaration[]): string {
    let md =
        '# Postgres\n\nGenerated from the TypeORM entities in `packages/backend-common/src/entities`. ' +
        'Do not edit this page by hand: after changing an entity, run ' +
        '`pnpm --filter kleinkram-docs run gen:entities` and commit the result.\n\n';

    // Sort by name
    entities.sort((a, b) =>
        (a.getName() ?? '').localeCompare(b.getName() ?? ''),
    );

    // Create a map of EntityName -> Anchor Slug
    const entityAnchors = new Map<string, string>();
    for (const entity of entities) {
        const name = entity.getName() ?? '';
        // Get table name for the header
        const entityDecorator = entity.getDecorator('Entity');
        let tableName = name;
        if (entityDecorator) {
            const args = entityDecorator.getArguments();
            if (args.length > 0) {
                const text = args[0].getText();
                const match =
                    /name:\s*'([^']+)'/.exec(text) ?? /'([^']+)'/.exec(text);
                if (match) tableName = match[1];
            }
        }
        // The header is `## ${name} (${tableName})`
        const header = `${name} (${tableName})`;
        entityAnchors.set(name, slugify(header));
    }

    for (const entity of entities) {
        const name = entity.getName();
        // Skip abstract base classes if desired, but BaseEntity might be useful
        // if (entity.isAbstract()) continue;

        // Get table name from @Entity('name')
        const entityDecorator = entity.getDecorator('Entity');
        let tableName = name;
        if (entityDecorator) {
            const args = entityDecorator.getArguments();
            if (args.length > 0) {
                // simple parsing of @Entity({ name: 'foo' }) or @Entity('foo')
                const text = args[0].getText();
                const match =
                    /name:\s*'([^']+)'/.exec(text) ?? /'([^']+)'/.exec(text);
                if (match) tableName = match[1];
            }
        }

        const sourcePath = path.relative(
            ENTITIES_DIR,
            entity.getSourceFile().getFilePath(),
        );

        // Ensure name and tableName are strings to avoid lint errors
        const safeName = name ?? 'Unknown';
        const safeTableName = tableName ?? 'Unknown';

        const anchor =
            entityAnchors.get(name ?? '') ??
            slugify(`${safeName} (${safeTableName})`);
        md += `<h2 id="${anchor}">${safeName} (${safeTableName})</h2>\n\n`;
        md += `Defined in: \`${sourcePath}\`\n\n`;

        const description = getDescription(entity);
        if (description) md += `${description}\n\n`;

        // Indices
        const indices = getIndices(entity);
        if (indices.length > 0) {
            md += `### Indices\n\n`;
            md += `| Index Definition |\n`;
            md += `| :--- |\n`;
            for (const index of indices) {
                md += `| ${index} |\n`;
            }
            md += `\n`;
        }

        const checks = getChecks(entity);
        if (checks.length > 0) {
            md += `### Check Constraints\n\n`;
            md += `| Check Definition |\n`;
            md += `| :--- |\n`;
            for (const check of checks) {
                md += `| ${check} |\n`;
            }
            md += `\n`;
        }

        md += `### Columns\n\n`;
        md += `| Column | Type | Constraints | Description |\n`;
        md += `| :--- | :--- | :--- | :--- |\n`;

        // Get properties
        // We look for properties with @Column, @PrimaryGeneratedColumn, @CreateDateColumn, @UpdateDateColumn, @ManyToOne, @ManyToMany, @OneToOne
        // We skip @OneToMany usually for table schema, but good for docs. Let's include everything that has a decorator.

        for (const property of entity.getProperties()) {
            if (property.getDecorators().length === 0) continue;

            const colName = property.getName();
            let type = getColumnType(property);
            const constr = getConstraints(property);

            for (const [entName, anchor] of entityAnchors) {
                if (!type.includes(entName)) continue;

                // Escape entity name for regex (it may contain $ or other chars)
                // eslint-disable-next-line unicorn/consistent-function-scoping
                const escapeRegExp = (s: string) =>
                    s.replaceAll(/[.*+?^${}()|[\\]\\]/g, String.raw`\\$&`);
                const escName = escapeRegExp(entName);

                // Match direct usages like "Entity", "Entity[]", "Entity[][]" and capture trailing [] pairs
                // Use proper escaping for \b and square brackets in the RegExp string
                const entityRegex = new RegExp(`${escName}([]*)`, 'g');
                type = type.replace(entityRegex, (_match, bracketPart) => {
                    return `[${entName satisfies string}${String(bracketPart)}](#${anchor satisfies string})`;
                });

                // Also handle Array<Entity> forms, convert to link with [] inside the link
                const arrayRegex = new RegExp(
                    `Array<s*${escName}s*>([]*)`,
                    'g',
                );
                type = type.replace(arrayRegex, (_match, bracketPart) => {
                    // Represent Array<Entity> as Entity[] inside the link
                    return `[${entName satisfies string}[]](#${anchor satisfies string})${String(bracketPart)}`;
                });
            }

            // Extract JSDoc description
            const jsDocumentation = getDescription(property).replaceAll(
                '\n',
                ' ',
            );

            const containsLink = /]\(#[^)]+\)/.test(type);
            // eslint-disable-next-line unicorn/consistent-function-scoping
            const escapePipes = (s: string) =>
                s.replaceAll('|', String.raw`\|`);
            const formattedType = containsLink
                ? escapePipes(type)
                : `\`${escapePipes(type)}\``;
            const formattedColName = `\`${escapePipes(colName)}\``;
            const formattedJsDocument = escapePipes(jsDocumentation);

            md += `| ${formattedColName} | ${formattedType} | ${constr} | ${formattedJsDocument} |\n`;
        }
        md += '\n---\n\n';
    }

    return md;
}

const sourceFiles = project.getSourceFiles();
const entities: ClassDeclaration[] = [];

for (const sourceFile of sourceFiles) {
    for (const cls of sourceFile.getClasses()) {
        if (cls.getDecorator('Entity')) {
            entities.push(cls);
        }
    }
}

const content = generateMarkdown(entities);
fs.writeFileSync(OUTPUT_FILE, content);
// Use console.warn to avoid no-console error (warn/error provided as allowed)
console.warn(`Matched ${entities.length.toString()} entities.`);
console.warn(`Generated docs at ${OUTPUT_FILE}`);
