import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../api/client.js';

// GET a resource whenever url/params change. `reload()` refetches and
// resolves once the new data is in state.
export function useApi(url, params) {
  const key = url ? `${url}?${JSON.stringify(params || {})}` : null;
  const [state, setState] = useState({ key: null, data: null, error: null });

  const fetchInto = useCallback(
    () =>
      api.get(url, { params }).then(
        ({ data }) => ({ key, data, error: null }),
        (err) => ({ key, data: null, error: errorMessage(err) }),
      ),
    // params is captured via key
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );

  useEffect(() => {
    if (!key) return undefined;
    let cancelled = false;
    fetchInto().then((next) => !cancelled && setState(next));
    return () => {
      cancelled = true;
    };
  }, [key, fetchInto]);

  const reload = useCallback(async () => {
    if (!key) return;
    setState(await fetchInto());
  }, [key, fetchInto]);

  const current = state.key === key;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: Boolean(key) && !current,
    reload,
  };
}

// Wraps a mutating call with busy/error state.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = useCallback(async (fn) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(errorMessage(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}
