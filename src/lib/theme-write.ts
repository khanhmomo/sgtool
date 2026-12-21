import type { AppTheme } from "./theme";

/**
 * Coalesced trailing-edge persistence for the authenticated theme preference.
 * Visual switching happens in the shell immediately; this writer debounces a
 * burst of changes, serializes actual network writes, and reports only the
 * outcome of the newest launched write. There is deliberately no unbounded
 * retry loop — the shell keeps the optimistic visual state usable and shows
 * an honest persistence warning when the final write fails.
 */
export function createThemePreferenceWriter({
  save,
  onSuccess,
  onFailure,
  debounceMs = 180,
}: {
  save: (theme: AppTheme) => Promise<void>;
  onSuccess?: () => void;
  onFailure?: () => void;
  debounceMs?: number;
}) {
  let desired: AppTheme = "light";
  let editVersion = 0;
  let writeVersion = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let loop: Promise<void> | null = null;

  function startLoop() {
    if (loop) return;
    loop = (async () => {
      let lastStarted = 0;
      while (lastStarted !== writeVersion) {
        lastStarted = writeVersion;
        const target = desired;
        try {
          await save(target);
          if (lastStarted === writeVersion) onSuccess?.();
        } catch {
          if (lastStarted === writeVersion) onFailure?.();
        }
      }
    })().finally(() => {
      loop = null;
    });
  }

  return {
    request(theme: AppTheme) {
      desired = theme;
      editVersion += 1;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        writeVersion = editVersion;
        startLoop();
      }, debounceMs);
    },
  };
}
