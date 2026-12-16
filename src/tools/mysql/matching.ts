import { objectKey, type Identity } from "./model.ts";

export interface MatchSource {
    schema?: string;
    objects: Identity[];
}

export function matchObjects(objects: Identity[], other: Identity[]) {
    const keys = new Set(other.map(objectKey));
    return objects.map(objectKey).filter(key => keys.has(key));
}

export function matchDatabase<T extends { schema: string }>(databases: T[], schema?: string) {
    const matches = databases.filter(db => db.schema === schema);
    return matches.length === 1 ? matches[0] : undefined;
}
