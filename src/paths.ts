import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function home(): string {
  return process.env.HQVM_HOME || path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'hqvm');
}
export function configDir(): string {
  return process.env.HQVM_CONFIG || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'hqvm');
}
export const vmsDir = () => path.join(home(), 'vms');
export const isosDir = () => path.join(home(), 'isos');
export const vmDir = (name: string) => path.join(vmsDir(), name);
export function ensureDirs() {
  for (const d of [vmsDir(), isosDir(), configDir()]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
}
