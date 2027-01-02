#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {main} from './page.mjs';
const args = process.argv.slice(2), end = args.indexOf('--'), json = (end < 0 ? args : args.slice(0, end)).includes('--json');
main(args, dirname(fileURLToPath(import.meta.url))).catch(error => {
	const message = String(error?.message || error);
	if (json) console.log(JSON.stringify({type: 'error', message})); else console.error(message);
	process.exitCode = 1;
});
