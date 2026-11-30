import { useCallback, useEffect, useState } from 'react';

/** Runs an async loader, re-running when deps change. Returns { data, error, loading, reload }. */
export function useAsync(loader, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(loader, deps);

  const reload = useCallback(
    async (silent = false) => {
      if (!silent) setState((s) => ({ ...s, loading: true }));
      try {
        const data = await run();
        setState({ data, error: null, loading: false });
      } catch (error) {
        setState((s) => ({ ...s, error, loading: false }));
      }
    },
    [run],
  );

  useEffect(() => {
    reload();
  }, [reload]);

  return { ...state, reload };
}
