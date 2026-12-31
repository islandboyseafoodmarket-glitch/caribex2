export async function ensureScannerSessionToken(
  currentToken: string | null | undefined,
  confirmStart: () => boolean,
  startSession: () => Promise<string>,
): Promise<string | null> {
  const existingToken = currentToken?.trim();
  if (existingToken) return existingToken;
  if (!confirmStart()) return null;

  const newToken = (await startSession()).trim();
  if (!newToken) throw new Error("Scanner session setup returned no token.");
  return newToken;
}
