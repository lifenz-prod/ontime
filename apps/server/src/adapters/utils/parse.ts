/**
 * @description Creates a nested object with keys from an array and assigns the `value` to the last key
 * @param {array} path - array to be nested
 * @param {string} value - value to assign
 * @returns {object | string | null} nested object or null if no object was created
 */
export const integrationPayloadFromPath = (path: string[], value?: unknown): object | string | null => {
  if (path.length === 1) {
    const key = path[0];
    return value === undefined ? key : { [key]: value };
  }

  const parsedValue = value === undefined ? path.at(-1) : value;
  const shortenedPath = value === undefined ? path.slice(0, -1) : path;

  const obj = shortenedPath.reduceRight((result, key) => ({ [key]: result }), parsedValue);

  return typeof obj === 'object' ? obj : null;
};

/** decodeURIComponent throws on a malformed escape; a half decoded value beats a 500 */
function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * @description Splits an HTTP integration request into the action and the payload the dispatcher reads
 *
 * Express hands the router its path still percent encoded, so a segment carrying a
 * value has to be decoded before it is used as one: `/loadsource/pco/Central%20AM`
 * means the source named `Central AM`. Each segment is decoded on its own, which
 * keeps an encoded slash inside the segment it belongs to rather than splitting the
 * path on it.
 * @param {string} path - the request path, leading slash and all
 * @param {object} query - the query string, already decoded by express
 */
export const integrationRequestFromPath = (
  path: string,
  query?: object,
): { action: string; payload: unknown } => {
  const segments = path.replace(/^\//, '').split('/').map(decodePathSegment);
  const action = segments.shift() ?? '';
  const payload = segments.length > 0 ? integrationPayloadFromPath(segments, query) : query;

  return { action, payload };
};
