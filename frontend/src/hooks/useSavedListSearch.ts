import { useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { readBrowsingPosition, saveBrowsingPosition } from '../utils/browsingPosition';

export function useSavedListSearch(kind: 'comics' | 'images' | 'library') {
  const [urlParams, setSearchParams] = useSearchParams();
  const searchParams = useMemo(() => {
    if (urlParams.size) return urlParams;
    return new URLSearchParams(readBrowsingPosition(kind));
  }, [kind, urlParams]);

  useEffect(() => {
    const saved = new URLSearchParams(searchParams);
    saved.delete('focus_id');
    saved.delete('focus');
    saveBrowsingPosition(kind, saved.toString());
  }, [kind, searchParams]);

  return [searchParams, setSearchParams] as const;
}
