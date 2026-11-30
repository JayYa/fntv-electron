import * as crypto from 'node:crypto';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PLAYLIST_ITEMS = 10000;
const MAX_ACCESS_COOKIE_LENGTH = 16384;

export interface PlaybackPrefetch {
    itemGuid: string;
    sourceIndex: number;
}

export interface PlaybackSessionInput {
    token: string;
    account: string;
    domain: string;
    accessCookie?: string;
    skipVerify: boolean;
    useNasLocal: boolean;
    itemGuids: string[];
    prefetch?: PlaybackPrefetch;
}

export interface PlaybackSession {
    token: string;
    account: string;
    domain: string;
    accessCookie: string;
    skipVerify: boolean;
    useNasLocal: boolean;
}

export interface PrefetchTarget extends PlaybackPrefetch {
    session: PlaybackSession;
}

export interface CreatedPlaybackSession {
    id: string;
    prefetch: PrefetchTarget | undefined;
}

function validPrefetch(prefetch: PlaybackPrefetch | undefined, allowedItems: Set<string>): PlaybackPrefetch | undefined {
    if (!prefetch || typeof prefetch.itemGuid !== 'string' || !allowedItems.has(prefetch.itemGuid)) return undefined;
    if (!Number.isInteger(prefetch.sourceIndex) || prefetch.sourceIndex < 0) return undefined;
    return { itemGuid: prefetch.itemGuid, sourceIndex: prefetch.sourceIndex };
}

interface Entry {
    session: PlaybackSession;
    allowedItems: Set<string>;
    expiresAt: number;
    createdAt: number;
    requested: boolean;
}

export class PlaybackSessionStore {
    private readonly sessions = new Map<string, Entry>();

    create(input: PlaybackSessionInput): CreatedPlaybackSession {
        const itemGuids = Array.isArray(input.itemGuids) ? input.itemGuids : [];
        if (!input.token || !input.account || !input.domain || itemGuids.length === 0) {
            throw new Error('missing required session parameters');
        }
        if (itemGuids.length > MAX_PLAYLIST_ITEMS) {
            throw new Error('too many playlist items');
        }
        const accessCookie = input.accessCookie ?? '';
        if (Buffer.byteLength(accessCookie, 'utf8') > MAX_ACCESS_COOKIE_LENGTH || /[\r\n]/.test(accessCookie)) {
            throw new Error('invalid access cookie');
        }
        const allowedItems = new Set<string>();
        for (const guid of itemGuids) {
            if (!guid) throw new Error('empty playlist item');
            allowedItems.add(guid);
        }

        const id = crypto.randomBytes(32).toString('hex');
        const now = Date.now();
        for (const [key, entry] of this.sessions) {
            if (now > entry.expiresAt) this.sessions.delete(key);
        }
        const session: PlaybackSession = {
            token: input.token,
            account: input.account,
            domain: input.domain,
            accessCookie,
            skipVerify: input.skipVerify === true,
            useNasLocal: input.useNasLocal === true,
        };
        this.sessions.set(id, {
            session,
            allowedItems,
            expiresAt: now + SESSION_TTL_MS,
            createdAt: now,
            requested: false,
        });
        const prefetch = validPrefetch(input.prefetch, allowedItems);
        return { id, prefetch: prefetch && { ...prefetch, session } };
    }

    resolve(id: string, itemGuid: string): PlaybackSession | undefined {
        const entry = this.sessions.get(id);
        if (!entry || Date.now() > entry.expiresAt) {
            this.sessions.delete(id);
            return undefined;
        }
        if (!entry.allowedItems.has(itemGuid)) return undefined;
        entry.expiresAt = Date.now() + SESSION_TTL_MS;
        return entry.session;
    }

    takeFirstRequestDelay(id: string): number | undefined {
        const entry = this.sessions.get(id);
        if (!entry || entry.requested) return undefined;
        entry.requested = true;
        return Date.now() - entry.createdAt;
    }
}
