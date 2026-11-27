export async function probeHealth(url: string): Promise<boolean> {
  const response = await fetch(url,{ redirect: 'error',signal: AbortSignal.timeout(5000) });
  if (!response.ok) { await response.body?.cancel(); return false; }
  const reader = response.body?.getReader();
  if (!reader) return false;
  const chunks: Uint8Array[] = []; let bytes = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      bytes += chunk.value.length; if (bytes > 65_536) return false;
      chunks.push(chunk.value);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return !!value && typeof value === 'object' && 'success' in value && value.success === true;
  } catch { return false; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
