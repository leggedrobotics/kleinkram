import type {
    ActionTemplateDto,
    TemplateOwnerDto,
} from '@kleinkram/api-dto/types/actions/action-template.dto';
import {
    AccessGroupType,
    TemplateOwnerKind,
    TemplateVisibility,
} from '@kleinkram/shared';

type OwnedTemplate = Pick<ActionTemplateDto, 'owner' | 'isSystem'>;

export const isPersonalOwner = (owner: TemplateOwnerDto | null): boolean =>
    owner?.groupType === AccessGroupType.PRIMARY;

export const ownerIcon = (owner: TemplateOwnerDto | null): string => {
    if (!owner) return 'sym_o_shield_person';
    if (owner.kind === TemplateOwnerKind.PROJECT) return 'sym_o_folder';
    switch (owner.groupType) {
        case AccessGroupType.PRIMARY: {
            return 'sym_o_person';
        }
        case AccessGroupType.AFFILIATION: {
            return 'sym_o_domain';
        }
        default: {
            return 'sym_o_group';
        }
    }
};

/** The owner as one short label, e.g. in the template list. */
export const ownerLabel = ({ owner, isSystem }: OwnedTemplate): string => {
    if (isSystem) return 'Kleinkram';
    return owner?.name ?? 'Admins';
};

export const templateOwnerIcon = ({
    owner,
    isSystem,
}: OwnedTemplate): string => (isSystem ? 'sym_o_settings' : ownerIcon(owner));

/**
 * Who saves versions, changes the owner and deletes a template of `owner`.
 * `you` names the caller's own primary group, which only the owner picker
 * offers.
 */
export const maintainersOf = (
    owner: TemplateOwnerDto | null,
    you = false,
): string => {
    if (!owner) return 'Only admins can change it.';
    if (owner.kind === TemplateOwnerKind.PROJECT)
        return `Users with Write access to ${owner.name} can change it.`;
    if (isPersonalOwner(owner))
        return you
            ? 'Only you can change it.'
            : `Only ${owner.name} can change it.`;
    return `Members of ${owner.name} can change it.`;
};

/** The label of the `OWNER` visibility for templates of `owner`. */
export const ownerOnlyLabel = (
    owner: TemplateOwnerDto | null,
    you = false,
): string => {
    if (!owner) return 'Admins only';
    if (owner.kind === TemplateOwnerKind.PROJECT)
        return `Users with access to ${owner.name}`;
    if (isPersonalOwner(owner)) return you ? 'Only you' : `Only ${owner.name}`;
    return `Members of ${owner.name}`;
};

export const visibilityLabel = (
    visibility: TemplateVisibility,
    owner: TemplateOwnerDto | null,
): string =>
    visibility === TemplateVisibility.EVERYONE
        ? 'Everyone'
        : ownerOnlyLabel(owner);
