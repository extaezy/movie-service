export const MAX_SEARCH_QUERY_LENGTH = 100;

export function limitSearchQuery(value: string): string {
  if (Array.from(value).length <= MAX_SEARCH_QUERY_LENGTH) return value;
  return Array.from(value.trim()).slice(0, MAX_SEARCH_QUERY_LENGTH).join('');
}
