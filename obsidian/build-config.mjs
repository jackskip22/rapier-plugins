import {readFileSync} from 'node:fs';

const {jpegxlDefaults} = JSON.parse(readFileSync(new URL('./node_modules/jpegxl/package.json', import.meta.url), 'utf8'));
export const codecDefines = {__OBSIDIAN_DEFAULTS__: JSON.stringify(jpegxlDefaults.products.obsidian)};
export const workerOptions = {platform: 'neutral', conditions: ['import'], mainFields: ['module', 'main'], define: codecDefines};
