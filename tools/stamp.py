#!/usr/bin/env python3
"""Stamp a build id into every module URL so browsers always load one consistent set of files.
Usage: python3 tools/stamp.py <build-id>   (run before each commit that changes js/ or css/)"""
import re, sys, json, pathlib, datetime
build = sys.argv[1]; root = pathlib.Path(__file__).resolve().parent.parent
at = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')  # when this build was made (shown in Settings)
for f in sorted((root / 'js').glob('*.js')):
    t = f.read_text(encoding='utf-8')
    t = re.sub(r"(from\s+'\./[a-z]+\.js)(\?v=[^']*)?'", lambda m: m.group(1) + '?v=' + build + "'", t)
    if f.name == 'util.js':
        t = re.sub(r"export const BUILD = '[^']*';", "export const BUILD = '" + build + "';", t)
        t = re.sub(r"export const BUILD_AT = '[^']*';", "export const BUILD_AT = '" + at + "';", t)
    f.write_text(t, encoding='utf-8')
h = root / 'index.html'; t = h.read_text(encoding='utf-8')
t = re.sub(r'src="js/main\.js(\?v=[^"]*)?"', 'src="js/main.js?v=' + build + '"', t)
t = re.sub(r'href="css/(app|anim)\.css(\?v=[^"]*)?"', lambda m: 'href="css/' + m.group(1) + '.css?v=' + build + '"', t)
h.write_text(t, encoding='utf-8')
(root / 'version.json').write_text(json.dumps({'build': build, 'at': at}) + '\n')
print('stamped', build, at)
