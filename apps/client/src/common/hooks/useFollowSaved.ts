import { useEffect } from 'react';

/**
 * Keeps a settings form on the saved settings while it has no unsaved edits, taking them whole.
 *
 * Use this for forms with a field array, instead of react-hook-form's `values` with `keepDirtyValues`:
 * that merges field by field, which brings deleted rows back with their contents missing.
 */
export default function useFollowSaved<T>(saved: T, isDirty: boolean, reset: (saved: T) => void) {
  useEffect(() => {
    if (!isDirty) reset(saved);
    // only new settings count: undoing an edit by hand should not reset the form under the cursor
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
}
