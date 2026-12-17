import { createContext, useContext, useEffect, useState } from "react";

/**
 * Where workspace state is saved. Normally localStorage under "workspace.*".
 * A candidate in an interview session gets sessionStorage under a separate
 * prefix instead, so the interview never touches their own practice work and
 * is gone when the tab closes.
 */
export const StorageScope = createContext({ storage: "local", prefix: "" });

function getStore(kind) {
  try {
    return kind === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return null; // storage blocked
  }
}

/** Read a saved value outside React (e.g. the interviewer sending their SQL setup). */
export function readStored(key, fallback, scope = { storage: "local", prefix: "" }) {
  try {
    const saved = getStore(scope.storage)?.getItem(scope.prefix + key);
    return saved != null ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * useState that's mirrored to browser storage: this visitor's browser only,
 * never sent anywhere.
 */
export function usePersistentState(key, initial) {
  const scope = useContext(StorageScope);
  const fullKey = scope.prefix + key;
  const [value, setValue] = useState(() => readStored(key, initial, scope));
  useEffect(() => {
    try {
      getStore(scope.storage)?.setItem(fullKey, JSON.stringify(value));
    } catch {
      // Storage full or blocked (e.g. private mode): keep working, just don't persist.
    }
  }, [scope.storage, fullKey, value]);
  return [value, setValue];
}
