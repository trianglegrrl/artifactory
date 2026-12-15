function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Returns rows with each BLOB value as a standard base64 string, so the result serializes as JSON. */
export function jsonSafeRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => row.map((value) => (value instanceof Uint8Array ? toBase64(value) : value)));
}
