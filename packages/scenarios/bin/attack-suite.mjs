#!/usr/bin/env node
import { cliEntry } from '../dist/attack/cli.js';

process.exitCode = await cliEntry(process.argv.slice(2));
