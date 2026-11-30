import * as http from 'node:http';
import * as https from 'node:https';
import type { ForwardTarget } from './forward';

const IDLE_SOCKET_TIMEOUT_MS = 5000;

const POOL_OPTIONS = { keepAlive: true, timeout: IDLE_SOCKET_TIMEOUT_MS };

const httpAgent = new http.Agent(POOL_OPTIONS);
const httpsAgentsByCa = new WeakMap<string[], Map<boolean, https.Agent>>();

function httpsAgent(rejectUnauthorized: boolean, ca: string[]): https.Agent {
    let agents = httpsAgentsByCa.get(ca);
    if (!agents) {
        agents = new Map();
        httpsAgentsByCa.set(ca, agents);
    }
    let agent = agents.get(rejectUnauthorized);
    if (!agent) {
        agent = new https.Agent({ ...POOL_OPTIONS, rejectUnauthorized, ca });
        agents.set(rejectUnauthorized, agent);
    }
    return agent;
}

export function openUpstream(
    target: ForwardTarget,
    headers: Record<string, string>,
    method: string,
    signal: AbortSignal,
): http.ClientRequest {
    const url = new URL(target.url);
    const isHttps = url.protocol === 'https:';
    const options: https.RequestOptions = {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        agent: isHttps ? httpsAgent(!target.skipVerify, target.ca) : httpAgent,
        signal,
    };
    return (isHttps ? https : http).request(options);
}
