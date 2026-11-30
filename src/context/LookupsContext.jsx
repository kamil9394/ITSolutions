import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { unwrap } from '../lib/data';

const LookupsCtx = createContext(null);

/** Companies, categories and locations — small reference lists used everywhere. */
export function LookupsProvider({ children }) {
  const [state, setState] = useState({ companies: [], categories: [], locations: [], ready: false });

  const reload = useCallback(async () => {
    const [companies, categories, locations] = await Promise.all([
      unwrap(supabase.from('companies').select('*').order('code', { ascending: false })),
      unwrap(supabase.from('categories').select('*').order('name')),
      unwrap(supabase.from('locations').select('*').order('name')),
    ]);
    setState({ companies, categories, locations, ready: true });
  }, []);

  useEffect(() => {
    reload().catch(console.error);
  }, [reload]);

  return <LookupsCtx.Provider value={{ ...state, reload }}>{children}</LookupsCtx.Provider>;
}

export const useLookups = () => useContext(LookupsCtx);
