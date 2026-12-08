// Runs the GDScript port's conformance test headless. GODOT env var overrides discovery.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const project = join(here, '..', 'godot');
const candidates = [
  process.env.GODOT,
  join(homedir(), 'Downloads/godot462/Godot_v4.6.2-stable_win64_console.exe'),
  '/Applications/Godot.app/Contents/MacOS/Godot',
  'godot4', 'godot',
].filter(Boolean);
const bin = candidates.find((c) => (!c.includes('/') && !c.includes('\\')) || existsSync(c));
const env = { ...process.env };
// Keep Godot's user data inside the checkout so test runs leave nothing behind.
if (process.platform === 'win32') {
  env.APPDATA = join(project, '.godot', 'tool-user');
  mkdirSync(env.APPDATA, { recursive: true });
}
// A GDScript runtime error leaves a -s script's SceneTree running, so cap each run.
const run = (args) => spawnSync(bin, ['--headless', '--path', project, ...args], { stdio: 'inherit', env, timeout: 120000 });
if (!existsSync(join(project, '.godot', 'global_script_class_cache.cfg'))) run(['--import']);
const r = run(['-s', 'res://tests/conformance.gd']);
if (r.error) console.error(r.error.message);
process.exit(r.status ?? 1);
