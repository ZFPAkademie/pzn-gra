/**
 * Sazby a platební podmínky rezervací (DEC-046, migrace 029).
 * Jediné místo, které z termínu a nastavení apartmánu určí, jaké sazby host dostane,
 * kolik zaplatí, do kdy a jestli může zdarma zrušit. Používá ho API dostupnosti,
 * založení rezervace, e-maily, rezervační karta, admin i cron upomínek.
 * Bez serverových závislostí — texty a formátování používá i widget v prohlížeči.
 *
 *   příjezd za 0–2 dny   → online nelze (telefon / e-mail), platba by nestihla dorazit
 *   příjezd za 3–14 dnů  → Last minute: standardní cena, platba do 24 h, nevratná
 *   příjezd za 15+ dnů   → Standard: zrušení zdarma a splatnost 14 dnů před příjezdem
 *                          + Nevratná (je-li u apartmánu zapnutá): o X % levnější, platba do 24 h
 */

import type { Locale } from '@/lib/i18n';
import { addDays, nightsBetween } from './dates';
import { formatMoney } from './money';

export type RateType = 'standard' | 'nonrefundable' | 'last_minute';

/** Bezplatné storno i splatnost standardní sazby: tolik dnů před příjezdem */
export const FREE_CANCELLATION_DAYS = 14;
/** Nejbližší příjezd, který jde rezervovat online (dnes + 3); dřív jen telefonicky */
export const ONLINE_MIN_LEAD_DAYS = 3;
/** Lhůta „platba ihned“ u převodu — po zavedení karty ji nahradí okamžitá platba */
export const PAY_NOW_HOURS = 24;
export const DEFAULT_NONREFUNDABLE_PCT = 12;

export interface RateSettings {
  nonrefundableEnabled: boolean;
  nonrefundableDiscountPct: number;
}

export interface NightPrice {
  date: string;
  cents: number;
}

export interface RateOffer {
  type: RateType;
  totalCents: number;
  /** Standardní cena (před slevou) */
  listCents: number;
  discountPct: number;
  nightly: NightPrice[];
  payNow: boolean;
  /** ISO čas splatnosti */
  paymentDueAt: string;
  /** Poslední den bezplatného storna (YYYY-MM-DD); null = nevratná */
  freeCancellationUntil: string | null;
}

export interface RateQuote {
  leadDays: number;
  /** Příjezd je moc brzy na online rezervaci */
  onlineClosed: boolean;
  offers: RateOffer[];
}

/** Cena po slevě — po nocích, ať součet sedí s cenami nocí poslanými do FDM */
export function discountNightly(nightly: NightPrice[], pct: number): NightPrice[] {
  return nightly.map((n) => ({ date: n.date, cents: Math.round((n.cents * (100 - pct)) / 100) }));
}

/** Cena „od“ po slevě nevratné sazby (stejné zaokrouhlení jako jedna noc) */
export function discountCents(cents: number, pct: number): number {
  return Math.round((cents * (100 - pct)) / 100);
}

function sum(nightly: NightPrice[]): number {
  return nightly.reduce((a, n) => a + n.cents, 0);
}

/** Dnešek v Praze pro daný okamžik */
function pragueDate(now: Date): string {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Prague' });
}

/** Konec dne (23:59:59) v Praze jako ISO — zimní i letní čas */
export function pragueEndOfDayIso(date: string): string {
  for (const offset of ['+01:00', '+02:00']) {
    const t = new Date(`${date}T23:59:59${offset}`);
    const local = t.toLocaleString('sv-SE', { timeZone: 'Europe/Prague' });
    if (local.startsWith(`${date} 23:59`)) return t.toISOString();
  }
  return new Date(`${date}T22:59:59Z`).toISOString();
}

export function leadDaysUntil(checkIn: string, now: Date = new Date()): number {
  return nightsBetween(pragueDate(now), checkIn);
}

export function quoteRates(
  nightly: NightPrice[],
  checkIn: string,
  settings: RateSettings,
  now: Date = new Date()
): RateQuote {
  const leadDays = leadDaysUntil(checkIn, now);
  if (leadDays < ONLINE_MIN_LEAD_DAYS) return { leadDays, onlineClosed: true, offers: [] };

  const listCents = sum(nightly);
  const payNowDue = new Date(now.getTime() + PAY_NOW_HOURS * 3600 * 1000).toISOString();

  if (leadDays <= FREE_CANCELLATION_DAYS) {
    return {
      leadDays,
      onlineClosed: false,
      offers: [
        {
          type: 'last_minute',
          totalCents: listCents,
          listCents,
          discountPct: 0,
          nightly,
          payNow: true,
          paymentDueAt: payNowDue,
          freeCancellationUntil: null,
        },
      ],
    };
  }

  const deadline = addDays(checkIn, -FREE_CANCELLATION_DAYS);
  const offers: RateOffer[] = [
    {
      type: 'standard',
      totalCents: listCents,
      listCents,
      discountPct: 0,
      nightly,
      payNow: false,
      paymentDueAt: pragueEndOfDayIso(deadline),
      freeCancellationUntil: deadline,
    },
  ];

  const pct = settings.nonrefundableDiscountPct;
  if (settings.nonrefundableEnabled && pct > 0 && pct < 100) {
    const discounted = discountNightly(nightly, pct);
    offers.push({
      type: 'nonrefundable',
      totalCents: sum(discounted),
      listCents,
      discountPct: pct,
      nightly: discounted,
      payNow: true,
      paymentDueAt: payNowDue,
      freeCancellationUntil: null,
    });
  }

  return { leadDays, onlineClosed: false, offers };
}

// ─── Texty (widget, karta, e-maily) ───────────────────────────────

const NUM_LOCALE: Record<Locale, string> = { cs: 'cs-CZ', en: 'en-GB', pl: 'pl-PL' };

/** Splatnost v pražském čase: „5. 2. 2027“, s časem „9. 12. 14:30“ */
export function formatDue(iso: string, locale: Locale, withTime: boolean): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString(NUM_LOCALE[locale], {
    timeZone: 'Europe/Prague',
    day: 'numeric',
    month: locale === 'cs' ? 'numeric' : 'short',
    ...(withTime ? {} : { year: 'numeric' }),
  });
  if (!withTime) return date;
  const time = d.toLocaleTimeString(NUM_LOCALE[locale], { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit' });
  return `${date} ${time}`;
}

/** Datum YYYY-MM-DD bez posunu časové zóny: „5. 2. 2027“ */
export function formatDay(date: string, locale: Locale): string {
  return new Date(date + 'T12:00:00Z').toLocaleDateString(NUM_LOCALE[locale], {
    timeZone: 'UTC',
    day: 'numeric',
    month: locale === 'cs' ? 'numeric' : 'short',
    year: 'numeric',
  });
}

export const RATE_TEXTS = {
  cs: {
    name: { standard: 'Standardní sazba', nonrefundable: 'Nevratná sazba', last_minute: 'Last minute' } as Record<RateType, string>,
    freeCancel: (d: string) => `Zrušení zdarma do ${d}`,
    noCancel: 'Nevratná — bez možnosti zrušení a změny termínu',
    payBy: (d: string) => `Platba do ${d}`,
    payNow: `Platba ihned, nejpozději do ${PAY_NOW_HOURS} hodin`,
    save: (x: string) => `Ušetříte ${x}`,
    discountTag: (pct: number) => `−${pct}\u00a0%`,
    choose: 'Zvolte sazbu',
    rate: 'Sazba',
    due: 'Splatnost',
    cancellation: 'Zrušení',
    nonrefundableFrom: 'nevratná sazba',
    standardFrom: (x: string) => `standardní od ${x}`,
    closedTitle: 'Příjezd do 2 dnů rezervujeme osobně',
    closedText: 'Na takto blízký termín by platba převodem nestihla dorazit. Ozvěte se nám, domluvíme se.',
    unavailableRate: 'Zvolená sazba už pro tento termín neplatí. Vyberte prosím sazbu znovu.',
  },
  en: {
    name: { standard: 'Standard rate', nonrefundable: 'Non-refundable rate', last_minute: 'Last minute' } as Record<RateType, string>,
    freeCancel: (d: string) => `Free cancellation until ${d}`,
    noCancel: 'Non-refundable — no cancellation or date changes',
    payBy: (d: string) => `Pay by ${d}`,
    payNow: `Pay now, within ${PAY_NOW_HOURS} hours at the latest`,
    save: (x: string) => `You save ${x}`,
    discountTag: (pct: number) => `−${pct}%`,
    choose: 'Choose your rate',
    rate: 'Rate',
    due: 'Payment due',
    cancellation: 'Cancellation',
    nonrefundableFrom: 'non-refundable rate',
    standardFrom: (x: string) => `standard from ${x}`,
    closedTitle: 'Arrivals within 2 days are booked directly with us',
    closedText: 'A bank transfer would not arrive in time for such a short notice. Get in touch and we will arrange it.',
    unavailableRate: 'The selected rate is no longer available for these dates. Please choose a rate again.',
  },
  pl: {
    name: { standard: 'Taryfa standardowa', nonrefundable: 'Taryfa bezzwrotna', last_minute: 'Last minute' } as Record<RateType, string>,
    freeCancel: (d: string) => `Bezpłatne anulowanie do ${d}`,
    noCancel: 'Bezzwrotna — bez możliwości anulowania i zmiany terminu',
    payBy: (d: string) => `Płatność do ${d}`,
    payNow: `Płatność od razu, najpóźniej w ciągu ${PAY_NOW_HOURS} godzin`,
    save: (x: string) => `Oszczędność ${x}`,
    discountTag: (pct: number) => `−${pct}%`,
    choose: 'Wybierz taryfę',
    rate: 'Taryfa',
    due: 'Termin płatności',
    cancellation: 'Anulowanie',
    nonrefundableFrom: 'taryfa bezzwrotna',
    standardFrom: (x: string) => `standardowa od ${x}`,
    closedTitle: 'Przyjazdy w ciągu 2 dni rezerwujemy bezpośrednio',
    closedText: 'Przy tak krótkim terminie przelew nie zdążyłby dotrzeć. Prosimy o kontakt, wszystko ustalimy.',
    unavailableRate: 'Wybrana taryfa nie jest już dostępna dla tego terminu. Prosimy wybrać taryfę ponownie.',
  },
};

/** Řádky podmínek sazby pro host — storno + platba */
export function rateTerms(
  offer: Pick<RateOffer, 'type' | 'payNow' | 'paymentDueAt' | 'freeCancellationUntil'>,
  locale: Locale
): { cancellation: string; payment: string } {
  const t = RATE_TEXTS[locale];
  return {
    cancellation: offer.freeCancellationUntil ? t.freeCancel(formatDay(offer.freeCancellationUntil, locale)) : t.noCancel,
    payment: offer.payNow ? t.payNow : t.payBy(formatDay(offer.freeCancellationUntil ?? offer.paymentDueAt.slice(0, 10), locale)),
  };
}

export function savingLabel(offer: Pick<RateOffer, 'listCents' | 'totalCents'>, currency: string, locale: Locale): string | null {
  const diff = offer.listCents - offer.totalCents;
  return diff > 0 ? RATE_TEXTS[locale].save(formatMoney(diff, currency, locale)) : null;
}

export function isRateType(v: unknown): v is RateType {
  return v === 'standard' || v === 'nonrefundable' || v === 'last_minute';
}
