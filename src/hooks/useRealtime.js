import { useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';

/** Calls `onChange` (debounced) whenever any of the given tables change. */
export function useRealtime(tables, onChange, delay = 500) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = tables.join(',');

  useEffect(() => {
    let timer;
    const channel = supabase.channel(`rt-${key}-${Math.random().toString(36).slice(2)}`);
    key.split(',').forEach((table) =>
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => cb.current(), delay);
      }),
    );
    channel.subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [key, delay]);
}
