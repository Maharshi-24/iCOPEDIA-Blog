import type { VercelRequest } from '@vercel/node';

// Server-side Supabase access for api/ functions. Only the public anon key is
// used: privileged RPCs check either the caller's admin JWT (is_admin()) or a
// shared secret the database keeps in Vault.
export const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://bdsaakhxumazaxigqchm.supabase.co';
export const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJkc2Fha2h4dW1hemF4aWdxY2htIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2NzYxMjYsImV4cCI6MjA4MzI1MjEyNn0.zlidJunY3hQDQrj2hJfvwM3GSh6wTCUwRxIh_DjhXV4';

export async function rpc<T>(name: string, args: Record<string, unknown>, bearer = `Bearer ${SUPABASE_ANON_KEY}`): Promise<T> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: bearer, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${name} failed (${res.status}): ${json?.message ?? 'no details'}`);
  return json as T;
}

export async function isAdmin(req: VercelRequest): Promise<boolean> {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return false;
  try {
    return (await rpc<boolean>('is_admin', {}, auth)) === true;
  } catch {
    return false;
  }
}
