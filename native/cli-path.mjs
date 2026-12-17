import {accessSync, constants, realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, dirname, isAbsolute, join, sep} from 'node:path';

// cmux's per-session wrappers need the terminal's PATH to launch the real CLI.
// Save the stable executable path (including normal package-manager symlinks).
export function findCli(name, registeredPath) {
  const directories = [
    ...(process.env.PATH || '').split(delimiter).filter(isAbsolute),
    join(homedir(), '.local', 'bin'),
    dirname(process.execPath),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin',
  ];
  const candidates = new Set([registeredPath, ...directories.map(dir => join(dir, name))]);
  for (const path of candidates) {
    if (!path || !isAbsolute(path) || path.split(sep).includes('cmux-cli-shims')) continue;
    try {
      const target = realpathSync(path);
      if (target.split(sep).includes('cmux-cli-shims') || target.includes('/cmux.app/Contents/Resources/bin/') ||
          !statSync(target).isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* Try the next installation. */ }
  }
  return '';
}
