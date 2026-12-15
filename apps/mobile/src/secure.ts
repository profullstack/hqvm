// Device keystore (Android Keystore / iOS Keychain). Server keys are God Mode: nothing here may
// fall back to AsyncStorage or a plain file.
import * as SecureStore from 'expo-secure-store';

const opts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export const secureGet = (k: string) => SecureStore.getItemAsync(k, opts);
export const secureSet = (k: string, v: string) => SecureStore.setItemAsync(k, v, opts);
export const secureDelete = (k: string) => SecureStore.deleteItemAsync(k, opts);
export const secureKind = 'device keystore';
