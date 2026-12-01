/** Opening a business's profile: what the list already knows travels with it (map data isn't stored anywhere). */
export type BusinessSnapshot = {
  id: string; name: string; category?: string; phone?: string; website?: string; address?: string; city?: string;
  lat?: number | null; lon?: number | null; hours?: string; score?: number; heat?: string; why?: string; insight?: string;
  opener?: string; pitch?: string; independent?: boolean;
};

const KEY = "fk.business.";

export function rememberBusiness(b: BusinessSnapshot) {
  try { sessionStorage.setItem(KEY + b.id, JSON.stringify(b)); } catch {}
}

export function recallBusiness(id: string): BusinessSnapshot | null {
  try { return JSON.parse(sessionStorage.getItem(KEY + id) || "null"); } catch { return null; }
}

export const businessHref = (id: string) => `/business/?id=${encodeURIComponent(id)}`;

/** A list row (Discover, Today) -> the snapshot. */
export function snapshotOf(r: Record<string, unknown>): BusinessSnapshot {
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : undefined);
  const n = (k: string) => (typeof r[k] === "number" ? (r[k] as number) : undefined);
  return {
    id: String(r.id), name: s("name") ?? String(r.id), category: s("category"), phone: s("phone"), website: s("website"),
    address: s("address"), city: s("city"), lat: n("lat") ?? null, lon: n("lon") ?? null, hours: s("hours"), score: n("score"),
    heat: s("heat"), why: s("why"), insight: s("insight"), opener: s("opener"), pitch: s("pitch"),
    independent: typeof r.independent === "boolean" ? (r.independent as boolean) : undefined,
  };
}
