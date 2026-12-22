export const UTM_FIELDS = ['utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent'];

export function utmFromUrl(value) {
  if (!value) return {};
  let url;
  try {
    const s = String(value).trim();
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return {};
  }
  const out = {};
  for (const field of UTM_FIELDS) {
    const v = url.searchParams.get(field.replace(/^utm(\w)/, (_, c) => `utm_${c.toLowerCase()}`));
    if (v) out[field] = v.slice(0, 300);
  }
  return out;
}

/** Explicit values win; the URL only fills gaps. */
export function resolveUtm(explicit, landingUrl) {
  const fromUrl = utmFromUrl(landingUrl);
  return Object.fromEntries(UTM_FIELDS.map((f) => [f, explicit[f] || fromUrl[f] || null]));
}
