import { net } from 'electron';
import { currentArch, currentPlatform, installerAssetName } from '../../public/platform';

export interface GitHubRepository {
    owner: string;
    repo: string;
}

const REQUEST_TIMEOUT_MS = 10000;

export class GitHubHttpError extends Error {
    readonly name = 'GitHubHttpError';

    constructor(readonly status: number, readonly headers: Headers, readonly githubMessage: string) {
        super(`GitHub 返回 HTTP ${status}${githubMessage ? `: ${githubMessage}` : ''}`);
    }
}

export function httpStatusOf(error: unknown): number | undefined {
    return error instanceof GitHubHttpError ? error.status : undefined;
}

export function rateLimitResetAt(error: unknown, now: number = Date.now()): Date | null {
    if (!(error instanceof GitHubHttpError) || (error.status !== 403 && error.status !== 429)) {
        return null;
    }
    const { headers } = error;
    const retryAfter = Number(headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
        return new Date(now + retryAfter * 1000);
    }
    const reset = Number(headers.get('x-ratelimit-reset'));
    if (headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(error.githubMessage) || error.status === 429) {
        return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000) : new Date(now + 60 * 60 * 1000);
    }
    return null;
}

export function describeGitHubError(error: unknown): string {
    if (!(error instanceof GitHubHttpError)) {
        const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
        return `${code || 'NETWORK'} ${message || ''}`.trim();
    }
    const { headers } = error;
    return [
        `HTTP ${error.status}`,
        `x-ratelimit-remaining=${headers.get('x-ratelimit-remaining') ?? '-'}`,
        `x-ratelimit-reset=${headers.get('x-ratelimit-reset') ?? '-'}`,
        `retry-after=${headers.get('retry-after') ?? '-'}`,
        `message=${error.githubMessage || '-'}`,
    ].join(' ');
}

export function isRetryable(error: unknown): boolean {
    const status = httpStatusOf(error);
    return status === undefined || status >= 500;
}

async function errorMessage(response: Response): Promise<string> {
    try {
        const body = JSON.parse(await response.text());
        return typeof body?.message === 'string' ? body.message : '';
    } catch {
        return '';
    }
}

export async function fetchGitHubJson<T>(url: string, userAgent: string): Promise<T> {
    const response = await net.fetch(url, {
        headers: { 'User-Agent': userAgent },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new GitHubHttpError(response.status, response.headers, await errorMessage(response));
    }
    return await response.json() as T;
}

export function releasePageUrl({ owner, repo }: GitHubRepository): string {
    return `https://github.com/${owner}/${repo}/releases/latest`;
}

function toHeaders(raw: Record<string, string | string[]>): Headers {
    const headers = new Headers();
    for (const [name, value] of Object.entries(raw)) {
        for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
    }
    return headers;
}

function tagFromLocation(location: string): string {
    const match = location.match(/\/releases\/tag\/([^/?#]+)/);
    if (!match) {
        throw new Error(`Release 页面没有指向具体版本: ${location || '无 Location'}`);
    }
    return decodeURIComponent(match[1]);
}

export function fetchLatestTagFromReleasePage(repository: GitHubRepository, userAgent: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const request = net.request({ url: releasePageUrl(repository), redirect: 'manual' });
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        let settled = false;
        const settle = (read: () => string) => {
            if (settled) return;
            settled = true;
            timeout.removeEventListener('abort', onTimeout);
            try {
                resolve(read());
            } catch (error) {
                reject(error);
            }
        };
        const abortAndSettle = (read: () => string) => {
            if (settled) return;
            settle(read);
            request.abort();
        };
        const onTimeout = () => abortAndSettle(() => { throw timeout.reason; });
        timeout.addEventListener('abort', onTimeout, { once: true });

        request.on('redirect', (_status: number, _method: string, redirectUrl: string) => {
            abortAndSettle(() => tagFromLocation(redirectUrl));
        });
        request.on('response', (response) => {
            response.on('data', () => {});
            const status = response.statusCode;
            settle(() => {
                if (status < 300 || status >= 400) {
                    throw new GitHubHttpError(status, toHeaders(response.headers), '');
                }
                const location = response.headers.location;
                return tagFromLocation(String((Array.isArray(location) ? location[0] : location) || ''));
            });
        });
        request.on('error', (error) => settle(() => { throw error; }));
        request.setHeader('User-Agent', userAgent);
        request.end();
    });
}

export function expectedAssetName(version: string, platform: NodeJS.Platform = currentPlatform(), arch: string = currentArch()): string | null {
    return installerAssetName(platform, arch, version);
}

export function assetDownloadUrl({ owner, repo }: GitHubRepository, tagName: string, assetName: string): string {
    return `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tagName)}/${assetName}`;
}

export function formatClock(date: Date): string {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
