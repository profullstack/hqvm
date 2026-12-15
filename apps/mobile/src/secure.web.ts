// Web build only (a development preview, not a shipped target): there is no keystore in a browser,
// so this uses localStorage. The servers screen says so. The phone builds use secure.ts.
const ls = () => globalThis.localStorage;
export const secureGet = async (k: string): Promise<string | null> => ls().getItem(k);
export const secureSet = async (k: string, v: string): Promise<void> => ls().setItem(k, v);
export const secureDelete = async (k: string): Promise<void> => ls().removeItem(k);
export const secureKind = 'browser localStorage (web preview: not a keystore)';
