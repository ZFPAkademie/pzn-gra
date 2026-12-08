'use client';

import { useEffect, useState } from 'react';
import { formatMoney } from '@/lib/booking-engine/money';
import { nightsLabel } from '@/lib/booking-engine/dates';
import { useLanguage } from '@/components/providers/language-provider';
import { RATE_TEXTS, rateTerms, savingLabel, type RateOffer, type RateType } from '@/lib/booking-engine/rates';
import { RENTAL_EMAIL, RENTAL_PHONE, telHref } from '@/data/rental-contact';

type RateInfo = Omit<RateOffer, 'nightly'>;

interface Props {
  apartmentSlug: string;
  checkIn: string;
  checkOut: string;
  /** Zvolená sazba (DEC-046) */
  selectedRate: RateType | null;
  onSelectRate: (rate: RateType | null) => void;
  /** Online rezervace pro tento termín není možná (příjezd do 2 dnů) */
  onClosedChange?: (closed: boolean) => void;
}

interface PriceData {
  available: boolean;
  nights: number;
  totalCents: number;
  pricePerNightCents: number;
  currency: string;
  onlineClosed?: boolean;
  rates?: RateInfo[];
}

/** Polské množné číslo: 1 / 2–4 (mimo 12–14) / ostatní */
function plPlural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

const TEXTS = {
  cs: {
    loadFailed: 'Nepodařilo se načíst cenu',
    unavailable: 'Vybrané termíny nejsou volné. Zvolte jiné datum.',
    summary: 'Přehled ceny',
    nights: (n: number) => nightsLabel(n, 'cs'),
    total: 'Celkem',
  },
  en: {
    loadFailed: 'The price could not be loaded',
    unavailable: 'The selected dates are not available. Please choose different dates.',
    summary: 'Price summary',
    nights: (n: number) => (n === 1 ? 'night' : 'nights'),
    total: 'Total',
  },
  pl: {
    loadFailed: 'Nie udało się wczytać ceny',
    unavailable: 'Wybrany termin nie jest dostępny. Prosimy wybrać inną datę.',
    summary: 'Podsumowanie ceny',
    nights: (n: number) => plPlural(n, 'noc', 'noce', 'nocy'),
    total: 'Razem',
  },
};

export function BookingPriceSummary({ apartmentSlug, checkIn, checkOut, selectedRate, onSelectRate, onClosedChange }: Props) {
  const { locale } = useLanguage();
  const t = TEXTS[locale];
  const rt = RATE_TEXTS[locale];
  const [data, setData] = useState<PriceData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!checkIn || !checkOut || checkIn >= checkOut) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(
      `/api/v1/apartments/${apartmentSlug}/availability?checkIn=${checkIn}&checkOut=${checkOut}`
    )
      .then((r) => r.json())
      .then((json: PriceData) => {
        if (cancelled) return;
        setData(json);
        const closed = !!json.onlineClosed;
        onClosedChange?.(closed);
        // Výchozí sazba = první nabízená (standardní / last minute); předchozí volbu podržet, platí-li dál
        const types = (json.rates ?? []).map((r) => r.type);
        onSelectRate(closed || !json.available ? null : selectedRate && types.includes(selectedRate) ? selectedRate : types[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setError(t.loadFailed);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sazba se volí jen po načtení nové ceny
  }, [apartmentSlug, checkIn, checkOut]);

  if (loading) {
    return (
      <div className="bg-stone border border-[#0B1626]/10 rounded-sm p-4 animate-pulse">
        <div className="h-4 bg-navy/10 rounded w-1/2 mb-2" />
        <div className="h-6 bg-navy/10 rounded w-1/3" />
      </div>
    );
  }

  // Příjezd do 2 dnů: kontakt má přednost před „obsazeno“ (host má zavolat, ne zkoušet jiný den)
  if (data?.onlineClosed) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-sm p-4 space-y-2">
        <p className="text-sm text-navy font-medium">{rt.closedTitle}</p>
        <p className="text-xs text-navy/60 leading-relaxed">{rt.closedText}</p>
        <div className="flex flex-col gap-1 pt-1 text-sm">
          {RENTAL_PHONE && (
            <a href={telHref(RENTAL_PHONE)} className="text-navy underline underline-offset-2 hover:text-[#b8913c]">
              {RENTAL_PHONE}
            </a>
          )}
          <a href={`mailto:${RENTAL_EMAIL}`} className="text-navy underline underline-offset-2 hover:text-[#b8913c]">
            {RENTAL_EMAIL}
          </a>
        </div>
      </div>
    );
  }

  if (error || (data && !data.available)) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-sm p-4">
        <p className="text-sm text-red-700">
          {error ?? t.unavailable}
        </p>
      </div>
    );
  }

  if (!data) return null;

  const rates = data.rates ?? [];
  const chosen = rates.find((r) => r.type === selectedRate) ?? rates[0] ?? null;
  const totalCents = chosen?.totalCents ?? data.totalCents;

  const checkInDate = new Date(checkIn + 'T12:00:00');
  const checkOutDate = new Date(checkOut + 'T12:00:00');
  const formatDate = (d: Date) =>
    d.toLocaleDateString(locale === 'cs' ? 'cs-CZ' : locale === 'pl' ? 'pl-PL' : 'en-GB', { day: 'numeric', month: 'short' });

  return (
    <div className="bg-stone border border-[#0B1626]/10 rounded-sm p-4">
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs text-navy/50 uppercase tracking-widest">{t.summary}</span>
        <span className="text-xs text-navy/50">
          {formatDate(checkInDate)} — {formatDate(checkOutDate)}
        </span>
      </div>

      <div className="space-y-2 text-sm text-navy/70 mb-3">
        <div className="flex justify-between">
          <span>{formatMoney(data.pricePerNightCents, data.currency, locale)} × {data.nights} {t.nights(data.nights)}</span>
          <span>{formatMoney(data.totalCents, data.currency, locale)}</span>
        </div>
      </div>

      {rates.length > 0 && (
        <fieldset className="mb-3 space-y-2">
          {rates.length > 1 && (
            <legend className="text-xs text-navy/50 uppercase tracking-widest mb-2">{rt.choose}</legend>
          )}
          {rates.map((r) => {
            const terms = rateTerms(r, locale);
            const saving = savingLabel(r, data.currency, locale);
            const active = chosen?.type === r.type;
            return (
              <label
                key={r.type}
                className={`flex gap-3 p-3 bg-white border cursor-pointer transition-colors ${
                  active ? 'border-[#C9A24D]' : 'border-navy/10 hover:border-navy/25'
                }`}
              >
                <input
                  type="radio"
                  name="rate"
                  value={r.type}
                  checked={active}
                  onChange={() => onSelectRate(r.type)}
                  className="mt-1 w-4 h-4 accent-[#C9A24D] shrink-0"
                />
                <span className="flex-1 min-w-0">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm text-navy">
                      {rt.name[r.type]}
                      {r.discountPct > 0 && (
                        <span className="ml-2 text-[11px] text-[#b8913c] whitespace-nowrap">{rt.discountTag(r.discountPct)}</span>
                      )}
                    </span>
                    <span className="text-sm text-navy whitespace-nowrap">{formatMoney(r.totalCents, data.currency, locale)}</span>
                  </span>
                  <span className="block text-[11px] text-navy/55 mt-1 leading-snug">{terms.cancellation}</span>
                  <span className="block text-[11px] text-navy/55 leading-snug">{terms.payment}</span>
                  {saving && <span className="block text-[11px] text-[#b8913c] mt-0.5">{saving}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}

      <div className="border-t border-navy/10 pt-3 flex justify-between items-baseline">
        <span className="text-sm text-navy/50">{t.total}</span>
        <span className="text-xl font-light text-navy">{formatMoney(totalCents, data.currency, locale)}</span>
      </div>
    </div>
  );
}
