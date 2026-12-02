import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

interface ScrollPosition {
  x: number;
  y: number;
}

function readPosition(key: string): ScrollPosition {
  try {
    const position: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (position && typeof position === 'object' && 'x' in position && 'y' in position
      && typeof position.x === 'number' && typeof position.y === 'number'
      && Number.isFinite(position.x) && Number.isFinite(position.y)
      && position.x >= 0 && position.y >= 0) {
      return { x: position.x, y: position.y };
    }
  } catch {}
  return { x: 0, y: 0 };
}

export function useCatalogScrollRestoration(ready: boolean) {
  const { key, pathname, search } = useLocation();
  const navigationType = useNavigationType();
  const target = useRef<ScrollPosition | null>(null);
  const position = useRef<ScrollPosition>({ x: 0, y: 0 });

  useLayoutEffect(() => {
    const storageKey = `movie-service:catalog-scroll:${key}:${pathname}${search}`;
    const previousRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    target.current = navigationType === 'POP' ? readPosition(storageKey) : { x: 0, y: 0 };
    position.current = target.current;
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    const trackPosition = () => {
      if (target.current === null) position.current = { x: window.scrollX, y: window.scrollY };
    };
    const savePosition = () => {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(position.current));
      } catch {}
    };
    window.addEventListener('scroll', trackPosition, { passive: true });
    window.addEventListener('pagehide', savePosition);
    return () => {
      savePosition();
      window.removeEventListener('scroll', trackPosition);
      window.removeEventListener('pagehide', savePosition);
      window.history.scrollRestoration = previousRestoration;
      window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    };
  }, [key, navigationType, pathname, search]);

  useLayoutEffect(() => {
    if (!ready || target.current === null) return;
    window.scrollTo({ left: target.current.x, top: target.current.y, behavior: 'instant' });
    position.current = { x: window.scrollX, y: window.scrollY };
    target.current = null;
  }, [key, navigationType, pathname, search, ready]);
}
