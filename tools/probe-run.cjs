// Runs a tsc-compiled (CommonJS) tool from .tmp/probe under plain Node. See tools/anatomy-probe.ts.
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(__dirname, '..', '.tmp', 'probe');
fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"commonjs"}\n');
const tool = process.argv.splice(2, 1)[0];
require(path.join(dir, 'tools', tool + '.js'));
