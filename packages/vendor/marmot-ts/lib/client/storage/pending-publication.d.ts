import type { PublicationRow } from "./database/types.js";
import type { PublishResponse } from "../nostr-interface.js";
import type { GroupPublishWork } from "../session/group-effects.js";
type CommitWork = Extract<GroupPublishWork, {
    kind: "groupEvolution" | "selfUpdate";
}>;
export interface PendingPublication {
    work: CommitWork;
    relays: string[];
    acknowledged: boolean;
    uncertain?: boolean;
    response?: Record<string, PublishResponse>;
}
/** Access to a group database's pending publication row. */
export interface PublicationRowStore {
    get(): Promise<PublicationRow | undefined>;
    /** Replaces (`null` deletes) the row in one transaction. */
    set(row: PublicationRow | null): Promise<void>;
}
/**
 * The pending commit publication, kept in the group database's publication
 * row. Local storage is trusted to the same extent as the canonical MLS
 * state store.
 */
export declare class PendingPublicationStore {
    readonly store: PublicationRowStore;
    constructor(store: PublicationRowStore);
    read(): Promise<PendingPublication | undefined>;
    write(record: PendingPublication): Promise<void>;
    clear(): Promise<void>;
}
export {};
