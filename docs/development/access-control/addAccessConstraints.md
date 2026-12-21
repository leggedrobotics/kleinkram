# Filtering listings based on user rights

Endpoints that list data return only what the user may read. Instead of checking every row in a guard, they add the
access rules to the database query with the helpers in `backend/src/endpoints/auth/auth-helper.ts`:

| Helper                               | Use for                                                                      |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| `addAccessConstraintsToProjectQuery` | Queries on `ProjectEntity`                                                   |
| `addAccessConstraintsToMissionQuery` | Queries on `MissionEntity`                                                   |
| `addAccessConstraintsToFileQuery`    | Queries on `FileEntity`                                                      |
| `addAccessConstraintsToTriggerQuery` | Queries on `ActionTriggerEntity`                                             |
| `addAccessConstraints`               | Other queries that join `project` and `mission` (e.g. topics, queue entries) |

Each helper takes the query builder and the UUID of the user, and restricts the query to the rows the user can read
through the access views (`project_access_view_entity`, `mission_access_view_entity`). The first four let admins see
every row. `addAccessConstraints` does not: skip it for admins.

Decide who is an admin with `isAdmin` (`packages/backend-common/src/auth/key-scope-context.ts`): a request made with an
API key never counts as an admin's. In a request made with an action key, every helper also admits the key's mission,
and the project of that mission in `addAccessConstraintsToProjectQuery`, so the key works on its mission even when its
creator's groups do not reach it.

Both views ignore group memberships past their `expirationDate`, and the project
view also ignores project grants past theirs (`mission_access` has no end date). Expired memberships stay in `group_membership` until the queue consumer's
expiry job deletes them, so a query that reads memberships without the views has to filter them too (see
`backend/src/services/membership-filters.ts`). The views also skip soft-deleted memberships, grants and access groups:
they are raw SQL, which gets no soft-delete filter from TypeORM. A query with `withDeleted()` has to restore that filter
on its joins in the same way. The guards (`ProjectGuardService`, `MissionGuardService`) and `AccessControlService` read
the same views.

```ts
let query = this.projectRepository.createQueryBuilder('project');
query = addAccessConstraintsToProjectQuery(query, user.uuid);
query.andWhere('project.name ILIKE :name', { name: `%${search}%` });
const [projects, count] = await query.getManyAndCount();
```

::: warning
The helpers refer to the entities by the aliases `project`, `mission` and `file`, so the query must use these aliases.
:::
