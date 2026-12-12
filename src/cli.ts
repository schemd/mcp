#!/usr/bin/env node
import process from 'node:process';
import { attachStdioTransport, createSchemdMcpServer } from './index.js';

const server = createSchemdMcpServer();
attachStdioTransport(server, process.stdin, process.stdout);
