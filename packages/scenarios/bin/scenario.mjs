#!/usr/bin/env node
import { cliEntry } from '../dist/cli.js';

process.exitCode = await cliEntry(process.argv.slice(2));
