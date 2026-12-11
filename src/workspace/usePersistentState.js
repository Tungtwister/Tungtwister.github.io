import { useEffect, useState } from "react";

/**
 * useState that's mirrored to localStorage: this visitor's browser only,
 * never sent anywhere.
 */
export function usePersistentState(key, initial) {
  const [value, setValue] = useState(() => {
    try {
      const saved = window.localStorage.getItem(key);
      return saved !== null ? JSON.parse(saved) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage full or blocked (e.g. private mode): keep working, just don't persist.
    }
  }, [key, value]);
  return [value, setValue];
}
