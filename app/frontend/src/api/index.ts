// Punctul unic de conectare. Aici se alege backendul, după .env.local:
//   mock      — backend simulat în browser (fără VITE_API_URL)
//   dani      — backendul echipei (FastAPI, branch backend_dani), prin adaptorul din dani.ts
//   contract  — un backend care vorbește direct contractul din src/contract (http.ts)

import { config } from '../config';
import type { AgentClient, Backend } from './backend';
import { httpAgent, httpBackend } from './http';
import { daniBackend } from './dani';
import { mockAgent, mockBackend } from '../mock/server';

const agentUrl = /^https?:/.test(config.agentPath) ? config.agentPath : `${config.apiUrl}${config.agentPath}`;

const real = config.apiKind === 'dani' ? daniBackend(config.apiUrl) : { api: httpBackend(config.apiUrl), agent: httpAgent(agentUrl) };

export const api: Backend = config.mock ? mockBackend : real.api;
export const agent: AgentClient = config.mock ? mockAgent : real.agent;
export const usingMock = config.mock;
export const apiKind = config.apiKind;

export { capabilities } from './capabilities';
export { auth } from './auth';
export { ApiError, newKey } from './backend';
export type { Backend, AgentClient, ComponentPatch, ClientDetails } from './backend';
