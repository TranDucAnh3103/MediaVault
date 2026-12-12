export interface WatchNavState {
  fromLibrary?: boolean;
  librarySearch?: string;
  focusMediaId?: string;
}

const LAST_LIBRARY_SEARCH_KEY = 'mediavault.library.lastSearch';
const LIBRARY_VIEW_MODE_KEY = 'mediavault.library.viewMode';

export function saveLastLibrarySearch(search: string): void {
  try {
    sessionStorage.setItem(LAST_LIBRARY_SEARCH_KEY, search);
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

export function loadLastLibrarySearch(): string | null {
  try {
    return sessionStorage.getItem(LAST_LIBRARY_SEARCH_KEY);
  } catch {
    return null;
  }
}

export function saveLibraryViewMode(mode: 'grid' | 'list'): void {
  try {
    sessionStorage.setItem(LIBRARY_VIEW_MODE_KEY, mode);
  } catch {
    // Ignore storage restrictions
  }
}

export function loadLibraryViewMode(): 'grid' | 'list' {
  try {
    return sessionStorage.getItem(LIBRARY_VIEW_MODE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}
