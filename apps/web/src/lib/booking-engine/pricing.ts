import { createSupabaseAdminClient } from '@/lib/supabase-server';
import type { BookingCurrency } from './money';
import { DEFAULT_NONREFUNDABLE_PCT, discountCents, type RateSettings } from './rates';

export interface PriceBreakdown {
  date: string;
  pricePerNightCents: number;
  ruleName: string | null;
}

export interface PriceResult {
  totalCents: number;
  pricePerNightCents: number;
  nights: number;
  minNights: number;
  breakdown: PriceBreakdown[];
  currency: BookingCurrency;
  /** 'fdm' = ceny z Front Desk Master, 'local' = pricing_rules/base_price */
  source: 'fdm' | 'local';
}

export interface FdmNight {
  date: string;
  price_cents: number | null;
  min_stay: number | null;
  currency: string | null;
}

/**
 * Cena pobytu z nocí fdm_calendar — jediné místo výpočtu pro rezervaci i hledání termínů.
 * Vrací null, když některá noc nemá cenu.
 */
export function priceFdmStay(
  nightsByDate: Map<string, FdmNight>,
  checkIn: string,
  checkOut: string
): PriceResult | null {
  const breakdown: PriceBreakdown[] = [];
  let totalCents = 0;
  let minNights = 2;
  let currency: BookingCurrency = 'EUR';

  const current = new Date(checkIn + 'T00:00:00Z');
  const end = new Date(checkOut + 'T00:00:00Z');
  while (current < end) {
    const dateStr = current.toISOString().slice(0, 10);
    const d = nightsByDate.get(dateStr);
    if (!d || d.price_cents == null) return null;
    breakdown.push({ date: dateStr, pricePerNightCents: d.price_cents, ruleName: 'FDM' });
    totalCents += d.price_cents;
    if (d.min_stay && d.min_stay > minNights) minNights = d.min_stay;
    if (d.currency === 'CZK' || d.currency === 'EUR') currency = d.currency;
    current.setUTCDate(current.getUTCDate() + 1);
  }

  const nights = breakdown.length;
  return {
    totalCents,
    pricePerNightCents: nights > 0 ? Math.round(totalCents / nights) : 0,
    nights,
    minNights,
    breakdown,
    currency,
    source: 'fdm',
  };
}

/**
 * Ceník z FDM (fdm_calendar, Standard Rate). Vrací null, když apartmán není na FDM
 * napojen; když napojen je, ale některá noc nemá cenu, vrací { missing: true } —
 * rezervovat pak nelze (FDM je zdroj pravdy, nic nedopočítáváme).
 */
async function calculateFdmPrice(
  apartmentId: string,
  checkIn: string,
  checkOut: string
): Promise<PriceResult | { missing: true } | null> {
  const admin = createSupabaseAdminClient();
  const { data: apt } = await admin
    .from('apartments')
    .select('fdm_room_use_id')
    .eq('id', apartmentId)
    .maybeSingle();
  if (!apt?.fdm_room_use_id) return null;

  const { data: days } = await admin
    .from('fdm_calendar')
    .select('date, price_cents, min_stay, currency')
    .eq('apartment_id', apartmentId)
    .gte('date', checkIn)
    .lt('date', checkOut)
    .order('date', { ascending: true });

  const byDate = new Map((days ?? []).map((d) => [d.date as string, d as FdmNight]));
  return priceFdmStay(byDate, checkIn, checkOut) ?? { missing: true };
}

/**
 * Kolik volných nocí musí cena v příštím roce pokrýt, aby šla na web jako „od“.
 * FDM má jednorázové slevy na jednu noc (např. neděle mezi pobyty za 65 € při běžných 95 €),
 * které host s min. pobytem prakticky nezarezervuje — „od 65“ pak klame.
 */
const PRICE_FROM_MIN_NIGHTS = 7;

/** Nejnižší cena platná aspoň PRICE_FROM_MIN_NIGHTS volných nocí; když žádná, nejnižší vůbec. */
function pickPriceFrom(
  rows: { price_cents: number | null; currency: string | null }[]
): { cents: number; currency: BookingCurrency } | null {
  const counts = new Map<number, number>();
  let currency: BookingCurrency = 'EUR';
  for (const r of rows) {
    if (r.price_cents == null) continue;
    counts.set(r.price_cents, (counts.get(r.price_cents) ?? 0) + 1);
    if (r.currency === 'CZK') currency = 'CZK';
  }
  if (counts.size === 0) return null;
  const prices = Array.from(counts.keys()).sort((a, b) => a - b);
  const regular = prices.find((p) => (counts.get(p) ?? 0) >= PRICE_FROM_MIN_NIGHTS);
  return { cents: regular ?? prices[0], currency };
}

/**
 * Cena „od“ pro jeden apartmán — volné, neuzavřené noci příštího roku.
 * Dotaz per apartmán: ~365 řádků, pod limitem PostgREST 1000 (dávkový .in() ho přetékal).
 */
async function fetchPriceFrom(apartmentId: string, today: string) {
  const admin = createSupabaseAdminClient();
  const { data } = await admin
    .from('fdm_calendar')
    .select('price_cents, currency')
    .eq('apartment_id', apartmentId)
    .gte('date', today)
    .eq('available', true)
    .eq('closed', false)
    .not('price_cents', 'is', null);
  return pickPriceFrom(data ?? []);
}

/**
 * Cena „od“: `cents` = standardní sazba, `nonrefundableCents` = po slevě nevratné sazby,
 * když ji apartmán nabízí (DEC-046). Na webu se ukazuje nižší s popiskem sazby.
 */
export interface PriceFrom {
  cents: number;
  currency: BookingCurrency;
  nonrefundableCents?: number;
}

function withRate(price: { cents: number; currency: BookingCurrency }, settings: RateSettings | undefined): PriceFrom {
  return settings?.nonrefundableEnabled
    ? {
        ...price,
        // Na celé jednotky nahoru — „od 75 €“ jako ve widgetu, nikdy nižší než skutečná cena noci
        nonrefundableCents: Math.ceil(discountCents(price.cents, settings.nonrefundableDiscountPct) / 100) * 100,
      }
    : price;
}

/** Nastavení sazeb apartmánů (migrace 029) — chybějící sloupce / řádek = jen standardní sazba */
export async function getRateSettingsMany(apartmentIds: string[]): Promise<Record<string, RateSettings>> {
  if (apartmentIds.length === 0) return {};
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('apartments')
    .select('id, nonrefundable_enabled, nonrefundable_discount_pct')
    .in('id', apartmentIds);
  if (error) console.error('[pricing] rate settings:', error.message);
  const out: Record<string, RateSettings> = {};
  for (const r of data ?? []) {
    out[r.id as string] = {
      nonrefundableEnabled: !!r.nonrefundable_enabled,
      nonrefundableDiscountPct: Number(r.nonrefundable_discount_pct ?? DEFAULT_NONREFUNDABLE_PCT),
    };
  }
  return out;
}

export async function getRateSettings(apartmentId: string): Promise<RateSettings> {
  const all = await getRateSettingsMany([apartmentId]);
  return all[apartmentId] ?? { nonrefundableEnabled: false, nonrefundableDiscountPct: DEFAULT_NONREFUNDABLE_PCT };
}

/** Batch varianta getFdmPriceFrom pro seznamy (sync → async: listy nemohou awaitovat v .map()). */
export async function getFdmPriceFromMany(apartmentIds: string[]): Promise<Record<string, PriceFrom>> {
  if (apartmentIds.length === 0) return {};
  const today = new Date().toISOString().slice(0, 10);
  const [results, settings] = await Promise.all([
    Promise.all(apartmentIds.map((id) => fetchPriceFrom(id, today))),
    getRateSettingsMany(apartmentIds),
  ]);
  const out: Record<string, PriceFrom> = {};
  apartmentIds.forEach((id, i) => {
    const r = results[i];
    if (r) out[id] = withRate(r, settings[id]);
  });
  return out;
}

/** Cena za noc „Pronájem od“ v příštím roce. Null = apartmán není na FDM nebo bez cen. */
export async function getFdmPriceFrom(apartmentId: string): Promise<PriceFrom | null> {
  const all = await getFdmPriceFromMany([apartmentId]);
  return all[apartmentId] ?? null;
}

export async function calculatePrice(
  apartmentId: string,
  checkIn: string,
  checkOut: string
): Promise<PriceResult | null> {
  // FDM je zdroj pravdy pro ceny napojených apartmánů
  const fdm = await calculateFdmPrice(apartmentId, checkIn, checkOut);
  if (fdm && 'missing' in fdm) return null;
  if (fdm) return fdm;

  const admin = createSupabaseAdminClient();

  const { data: apartment, error: aptError } = await admin
    .from('apartments')
    .select('base_price_cents')
    .eq('id', apartmentId)
    .maybeSingle();

  if (aptError || !apartment) {
    console.error('[pricing] apartment not found:', aptError);
    return null;
  }

  const basePriceCents: number = apartment.base_price_cents ?? 0;

  const { data: rules } = await admin
    .from('pricing_rules')
    .select('name, start_date, end_date, price_per_night_cents, min_nights')
    .eq('apartment_id', apartmentId)
    .lte('start_date', checkOut)
    .gte('end_date', checkIn)
    .order('start_date', { ascending: true });

  const current = new Date(checkIn);
  const end = new Date(checkOut);
  const breakdown: PriceBreakdown[] = [];
  let totalCents = 0;

  while (current < end) {
    const dateStr = current.toISOString().slice(0, 10);

    const matchingRule = (rules || []).find((rule) => {
      return dateStr >= rule.start_date && dateStr <= rule.end_date;
    });

    const nightCents = matchingRule
      ? matchingRule.price_per_night_cents
      : basePriceCents;

    breakdown.push({
      date: dateStr,
      pricePerNightCents: nightCents,
      ruleName: matchingRule ? matchingRule.name : null,
    });

    totalCents += nightCents;
    current.setDate(current.getDate() + 1);
  }

  const nights = breakdown.length;
  const avgPricePerNight = nights > 0 ? Math.round(totalCents / nights) : basePriceCents;

  const overlappingRules = (rules || []).filter((rule) => {
    return rule.start_date <= checkOut && rule.end_date >= checkIn;
  });
  const minNights = overlappingRules.reduce((max, rule) => {
    const ruleMin = rule.min_nights ?? 2;
    return ruleMin > max ? ruleMin : max;
  }, 2);

  return {
    totalCents,
    pricePerNightCents: avgPricePerNight,
    nights,
    minNights,
    breakdown,
    currency: 'CZK',
    source: 'local',
  };
}
