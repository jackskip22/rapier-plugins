#!/usr/bin/env python3
"""Take the published Rapier Sans for Word, PDF and the screens, and cut the Mono's two static faces from its shipped WOFF2.

Requires fontTools 4.61.1 and Brotli. Node's built-in Brotli is sufficient where
the Python extension is absent. This is asset preparation, never export work.
"""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import types

try:
    import brotli
except ImportError:
    node = os.environ.get('NODE', 'node')
    def decompress(data):
        return subprocess.run([node, '-e',
            'const fs=require("node:fs"),z=require("node:zlib");'
            'process.stdout.write(z.brotliDecompressSync(fs.readFileSync(0)))'],
            input=data, stdout=subprocess.PIPE, check=True).stdout
    sys.modules['brotli'] = types.SimpleNamespace(decompress=decompress)

import fontTools
from fontTools import subset
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

if fontTools.__version__ != '4.61.1':
    raise RuntimeError('The recorded Word font derivation uses fontTools 4.61.1')

root = Path(__file__).resolve().parents[1]
folder = root / 'shell/fonts'
provenance = json.loads((folder / 'PROVENANCE.json').read_text())
notice = re.search(r'Rapier Sans · Gothic Web Mono · Carlito · M PLUS U · Gothic Web</span>[\s\S]*?<pre class="license-text">([\s\S]*?)</pre>',
                  (root / 'editor/ui.html').read_text()).group(1)
for family, source in provenance['fonts'].items():
    data = (folder / source['file']).read_bytes()
    font = TTFont(io.BytesIO(data))
    source.update(version='.'.join(re.sub(r'\D', '', font['name'].getDebugName(5).split(';')[0]).ljust(4, '0')[at] for at in (0, 1, 3)),
        bytes=len(data), sha256=hashlib.sha256(data).hexdigest(), axes={axis.axisTag: [axis.minValue, axis.defaultValue, axis.maxValue] for axis in font['fvar'].axes})
sans = provenance['fonts']['Rapier Sans']
latin = (folder / 'RapierSans-latin.woff2').read_bytes()
sans['latin'] = {'file': 'RapierSans-latin.woff2', 'note': 'The published latin part, for the site pages.', 'bytes': len(latin), 'sha256': hashlib.sha256(latin).hexdigest()}
sans['source'] = 'https://cdn.jsdelivr.net/npm/rapier-sans@' + sans['version'] + '/fonts/webfonts/RapierSans.woff2'
low, _, high = (int(value) for value in sans['axes']['wght'])
def rewrite(path, *changes):
    text = (root / path).read_text()
    for pattern, said in changes:
        text, count = re.subn(pattern, lambda _: said, text)
        if not count: raise RuntimeError(path + ' has no ' + pattern)
    (root / path).write_text(text)
rewrite('math/build-font.py', (r'TEXT_URL = "[^"]*"', 'TEXT_URL = "' + sans['source'] + '"'), (r'TEXT_SHA256 = "[^"]*"', 'TEXT_SHA256 = "' + sans['sha256'] + '"'))
rewrite('math/FONT-SOURCE.md', (r'\| Rapier Sans \d[^|]*\| `[0-9a-f]{64}` \|', f"| Rapier Sans {sans['version']}, weight axis {low}–{high} | `{sans['sha256']}` |"),
    (r'<https://[^>]*RapierSans\.woff2>', '<' + sans['source'] + '>'))
rewrite('tools/compliance-pack.mjs', (r"name: 'Rapier Sans', version: '[^']*'", "name: 'Rapier Sans', version: '" + sans['version'] + "'"),
    (r"(?<=rapier-sans', note: )'font, weight axis \d+ to \d+'", f"'font, weight axis {low} to {high}'"))
resources = json.loads((root / 'shell/math-resources.json').read_text())
for source in resources['sources']:
    if source['file'] in ('math/build-font.py', 'math/FONT-SOURCE.md'):
        data = (root / source['file']).read_bytes()
        source.update(bytes=len(data), sha256=hashlib.sha256(data).hexdigest())
(root / 'shell/math-resources.json').write_text(json.dumps(resources, indent=2, ensure_ascii=False) + '\n')
OLDER = {'Rapier Sans': 'Geist', 'Gothic Web Mono': 'Geist Mono'}
def static(source_family, weight):
    font = TTFont(io.BytesIO((folder / provenance['fonts'][source_family]['file']).read_bytes()), recalcTimestamp=False)
    font['name'].names = [name for name in font['name'].names if name.platformID == 3]
    return instantiateVariableFont(font, {axis.axisTag: weight if axis.axisTag == 'wght' else axis.defaultValue for axis in font['fvar'].axes}, inplace=True)
def published():
    chosen = json.loads((root.parent / 'ui/fonts.json').read_text())['sans']
    wanted = ['fonts/variable/RapierSans[GRAD,opsz,wght].ttf', 'fonts/ttf/RapierSans-Regular.ttf', 'fonts/ttf/RapierSans-Bold.ttf', 'fonts/webfonts/RapierSansCircled.woff2']
    with tempfile.TemporaryDirectory() as made:
        file = subprocess.run(['npm', 'pack', f"{chosen['package']}@{chosen['version']}", '--silent', '--pack-destination', made], stdout=subprocess.PIPE, check=True, text=True).stdout.split()[-1]
        with tarfile.open(Path(made) / file) as archive: return {name: archive.extractfile('package/' + name).read() for name in wanted}, chosen['files']
sans_files, sans_parts = published()
sans['published'] = {name: hashlib.sha256(data).hexdigest() for name, data in sans_files.items()}
def lettered(name, parts, axes=None):
    font = TTFont(io.BytesIO(sans_files[name]), recalcTimestamp=False)
    ends = [[int(end, 16) for end in span[2:].split('-')] for part in parts for span in sans_parts[part]['range'].split(',')]
    cut = subset.Subsetter(subset.Options(layout_features=['kern'], name_IDs=['*'], notdef_outline=True, hinting=True, recalc_timestamp=False))
    cut.populate(unicodes=[code for low, *high in ends for code in range(low, (high or [low])[0] + 1)])
    cut.subset(font)
    whole = TTFont(io.BytesIO(sans_files[name]))
    held, given = font.getGlyphSet(), whole.getGlyphSet()
    for code, glyph in font.getBestCmap().items():
        ours, theirs = DecomposingRecordingPen(held), DecomposingRecordingPen(given)
        held[glyph].draw(ours); given[whole.getBestCmap()[code]].draw(theirs)
        if ours.value != theirs.value or held[glyph].width != given[whole.getBestCmap()[code]].width: raise RuntimeError(name + ' changed at U+%X' % code)
    if axes: font = instantiateVariableFont(font, axes)
    output = io.BytesIO()
    font.flavor = 'woff2' if axes else None
    font.save(output)
    return output.getvalue()
rewrite('spec/markdown-style.css', (r"(?<='Rapier Sans Circled';src:url\(data:font/woff2;base64,)[^)]+", base64.b64encode(sans_files['fonts/webfonts/RapierSansCircled.woff2']).decode()))
rows = [
    ('Rapier Sans', 'Rapier Sans', 400, 'Regular'),
    ('Rapier Sans', 'Rapier Sans', 700, 'Bold'),
    ('Gothic Web Mono', 'Gothic Web Mono', 400, 'Regular'),
    ('Gothic Web Mono', 'Gothic Web Mono', 600, 'Bold'),
]
assets = []
font_data = bytearray()
for source_family, family, weight, style in rows:
    if source_family == 'Rapier Sans': sfnt = lettered(f'fonts/ttf/RapierSans-{style}.ttf', ('latin', 'more'))
    else:
        font = static(source_family, weight)
        font.flavor = None
        font['OS/2'].usWeightClass = weight
        bold = style == 'Bold'
        font['OS/2'].fsSelection = (font['OS/2'].fsSelection & ~96) | (32 if bold else 64)
        font['head'].macStyle = (font['head'].macStyle & ~1) | int(bold)
        stem = family.replace(' ', '') + '-' + style
        for name_id, value in [(1, family), (2, style), (3, stem + ';static-wght' + str(weight)),
                               (4, family + ' ' + style), (6, stem), (13, notice),
                               (14, 'http://scripts.sil.org/OFL'), (16, family), (17, style)]:
            font['name'].setName(value, name_id, 3, 1, 0x409)
        output = io.BytesIO()
        font.save(output)
        sfnt = output.getvalue()
    digest = hashlib.sha256(sfnt).hexdigest()
    assets.append({'family': family, 'style': style, 'weight': weight, **({'weights': [600, 700] if family == 'Rapier Sans' else ['600 700']} if style == 'Bold' else {}), 'also': OLDER[family],
        'bytes': len(sfnt), 'sha256': digest,
        'offset': len(font_data)})
    font_data.extend(sfnt)

screen_data = lettered('fonts/variable/RapierSans[GRAD,opsz,wght].ttf', ('latin',), {'wght': (400, 400, 700), 'GRAD': (-60, 0, 0)})
drawn = sorted(TTFont(io.BytesIO(screen_data)).getBestCmap())
spans = []
for code in drawn:
    if spans and code == spans[-1][1] + 1: spans[-1][1] = code
    else: spans.append([code, code])
span = ','.join('U+%X' % low + ('-%X' % high if high > low else '') for low, high in spans)
screen = {'family': 'Rapier Sans', 'weights': [400, 600, 700], 'unicodeRange': span, 'bytes': len(screen_data), 'sha256': hashlib.sha256(screen_data).hexdigest()}

packed = subprocess.run([os.environ.get('NODE', 'node'), '--input-type=module', '-e',
    'import fs from "node:fs"; import zlib from "node:zlib"; '
    'import {encodeBrotliNoDict} from "./tools/brotli-no-dict.mjs"; '
    'const bytes=fs.readFileSync(0),packed=Buffer.from(encodeBrotliNoDict(bytes,{quality:11,mode:zlib.constants.BROTLI_MODE_FONT,lgwin:22})); '
    'if(!zlib.brotliDecompressSync(packed).equals(bytes))throw Error("Font packing changed bytes"); '
    'process.stdout.write(packed);'], cwd=root, input=font_data, stdout=subprocess.PIPE, check=True).stdout

(folder / 'docx-fonts.mjs').write_text(
    '// Rapier Sans and Gothic Web Mono font software: original copyright notices retained in each sfnt.\n'
    '// SIL Open Font License 1.1; license retained in each sfnt name table and editor/ui.html.\n'
    '// Generated by tools/build-docx-fonts.py. See PROVENANCE.json; do not hand-edit.\n'
    'import {decodeBrotli} from "../../draw/font-brotli.mjs";\n'
    'const PACKED = ' + json.dumps(base64.b64encode(packed).decode('ascii')) + ';\n'
    'let decoded;\n'
    'function fontView(offset, length) {\n'
    '  decoded ||= decodeBrotli(Uint8Array.from(atob(PACKED), c => c.charCodeAt(0)), ' + str(len(font_data)) + ', {dictionary: false});\n'
    '  return decoded.subarray(offset, offset + length);\n'
    '}\n'
    'function fontData(offset, length) {\n'
    '  const bytes = fontView(offset, length);\n'
    '  let binary = "";\n'
    '  for (let at = 0; at < bytes.length; at += 8192)\n'
    '    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));\n'
    '  return btoa(binary);\n'
    '}\n'
    'export const DOCX_FONTS = Object.freeze(' + json.dumps(assets, separators=(',', ':')) + '.map(({offset, ...font}) => {\n'
    '  let data;\n'
    '  return Object.freeze({...font, get data() { return data ??= fontData(offset, font.bytes); },\n'
    '    read() { return fontView(offset, font.bytes).slice(); }});\n'
    '}));\n'
    "// Rapier Sans for the editor's screens: Latin, with the night grade. Every other letter, Word and PDF take the faces above.\n"
    '// A string of its own: a part that opens Word files carries the faces and not this one.\n'
    'export const SCREEN_FONT = Object.freeze(' + json.dumps(screen, separators=(',', ':'))[:-1] + ',read:() => Uint8Array.from(atob(' + json.dumps(base64.b64encode(screen_data).decode('ascii')) + '), c => c.charCodeAt(0))});\n')
provenance['word'] = {
    'generator': 'tools/build-docx-fonts.py', 'fonttools': fontTools.__version__,
    'source': 'Rapier Sans: fonts/ttf/RapierSans-Regular.ttf and -Bold.ttf of the package above, cut to Latin letters alone. Gothic Web Mono: the WOFF2 file above; no glyph redrawn',
    'instancing': 'the Mono alone: static wght400,600 sfnt, every other axis at its default; recalcTimestamp=False; native regular/bold family names; original copyright retained; full OFL license from editor/ui.html in name13',
    'packing': 'one Brotli stream (Node, quality11, font mode, lgwin22); exact sfnt bytes expanded lazily by draw/font-brotli.mjs; immutable faces expose owned binary reads and synchronous base64 data',
    'fonts': [{key: value for key, value in asset.items() if key != 'offset'} for asset in assets],
}
sans.pop('text', None)
provenance.pop('title', None)
(folder / 'PROVENANCE.json').write_text(json.dumps(provenance, indent=2) + '\n')
print(json.dumps({'fonts': len(assets), 'sfntBytes': sum(asset['bytes'] for asset in assets)}))
