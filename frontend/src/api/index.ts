// Punctul unic de conectare. Aici se alege mock sau backend real, după .env.local.

import { config } from '../config';
import type { AgentClient, Backend } from './backend';
import { httpAgent, httpBackend } from './http';
import { mockAgent, mockBackend } from '../mock/server';

const agentUrl = /^https?:/.test(config.agentPath) ? config.agentPath : `${config.apiUrl}${config.agentPath}`;

export const api: Backend = config.mock ? mockBackend : httpBackend(config.apiUrl);
export const agent: AgentClient = config.mock ? mockAgent : httpAgent(agentUrl);
export const usingMock = config.mock;

export { ApiError, newKey } from './backend';
export type { Backend, AgentClient, ComponentPatch, ClientDetails } from './backend';
