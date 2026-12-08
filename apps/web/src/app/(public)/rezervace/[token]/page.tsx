import { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import { cookies } from 'next/headers';
import { getBookingByToken } from '@/lib/booking-engine/bookings';
import { getRentalApartmentBySlug, getApartmentBySlugDB, localizeApartment, layoutLabel } from '@/lib/apartments';
import type { Locale } from '@/lib/i18n';
import { getApartmentHeroImage } from '@/data/apartment-images';
import { generatePaymentQR } from '@/lib/qr';
import { getBankDetails } from '@/lib/bank';
import { formatMoney } from '@/lib/booking-engine/money';
import { formatDay, formatDue, isRateType, RATE_TEXTS, rateTerms } from '@/lib/booking-engine/rates';
import { RENTAL_EMAIL, RENTAL_PHONE, telHref } from '@/data/rental-contact';
import { CopyButton } from './copy-button';
import { MessagesThread } from './messages-thread';

interface Props { params: { token: string } }

export const dynamic = 'force-dynamic';

/**
 * Jazyk karty: cookie NEXT_LOCALE, pokud ji návštěvník výslovně nastavil přepínačem,
 * jinak jazyk, ve kterém host rezervaci odeslal (odkaz z e-mailu v prohlížeči bez cookie).
 */
function resolveLocale(bookingLanguage: string | null | undefined): Locale {
  const cookieLocale = cookies().get('NEXT_LOCALE')?.value;
  if (cookieLocale === 'cs' || cookieLocale === 'en' || cookieLocale === 'pl') return cookieLocale;
  return bookingLanguage === 'en' ? 'en' : bookingLanguage === 'pl' ? 'pl' : 'cs';
}

type BookingApt = { slug: string; title: string; title_en?: string | null; title_pl?: string | null };

function aptTitle(apt: BookingApt | null, locale: Locale): string | undefined {
  return (locale === 'pl' ? apt?.title_pl ?? apt?.title_en : locale === 'en' ? apt?.title_en : null) ?? apt?.title;
}

/** 1 noc · 2–4 noce (22–24 …) · 5+ nocy (12–14 …) */
function plPlural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

const TOWN: Record<Locale, string> = { cs: 'Špindlerův Mlýn', en: 'Špindlerův Mlýn', pl: 'Szpindlerowy Młyn' };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const booking = await getBookingByToken(params.token);
  const apt = booking?.apartments as unknown as BookingApt | null;
  const locale = resolveLocale(booking?.language);
  const title = aptTitle(apt, locale);
  const label = ({ cs: 'Rezervace', en: 'Reservation', pl: 'Rezerwacja' } as const)[locale];
  return {
    title: title ? `${label} — ${title} | Pod Zlatým návrším` : `${label} | Pod Zlatým návrším`,
    robots: { index: false },
  };
}

function fmtAmount(cents: number, currency: string = 'CZK', locale: Locale = 'cs') {
  return formatMoney(cents, currency, locale);
}
function fmtDay(d: string, locale: Locale) {
  return new Date(d + 'T12:00:00').toLocaleDateString(locale === 'cs' ? 'cs-CZ' : locale === 'pl' ? 'pl-PL' : 'en-GB', { weekday: 'long' });
}
function fmtShort(d: string, locale: Locale) {
  const date = new Date(d + 'T12:00:00');
  if (locale === 'en') return `${date.getDate()} ${date.toLocaleDateString('en-GB', { month: 'long' })}`;
  // pl: dopełniacz — 14 października
  if (locale === 'pl') return date.toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' });
  return `${date.getDate()}. ${date.toLocaleDateString('cs-CZ', { month: 'long' })}`;
}

const CONTACT_EMAIL = RENTAL_EMAIL;

/** Splatnost na kartě (DEC-046) */
const DUE_TEXTS: Record<Locale, { due: (d: string) => string; overdue: string }> = {
  cs: { due: (d) => `Uhraďte prosím do ${d}`, overdue: 'Platba je po splatnosti. Pokud jste už zaplatili, nic nedělejte, potvrzení pošleme po připsání.' },
  en: { due: (d) => `Please pay by ${d}`, overdue: 'The payment is overdue. If you have already paid, there is nothing to do; we will confirm once it arrives.' },
  pl: { due: (d) => `Prosimy o wpłatę do ${d}`, overdue: 'Termin płatności upłynął. Jeśli już Państwo zapłacili, nic nie trzeba robić — potwierdzimy po zaksięgowaniu.' },
};

export default async function BookingTokenPage({ params }: Props) {
  const booking = await getBookingByToken(params.token);
  if (!booking) notFound();

  const locale = resolveLocale(booking.language);
  const apt = booking.apartments as unknown as BookingApt | null;
  const title = aptTitle(apt, locale);
  const staticAptCs = apt?.slug ? getRentalApartmentBySlug(apt.slug) : null;
  const heroImage = apt?.slug ? await getApartmentHeroImage(apt.slug) : null;

  // EN/PL: texty apartmánu z DB (_en/_pl sloupce, fallback EN → čeština), čísla ze statických dat
  let staticApt = staticAptCs;
  if ((locale === 'en' || locale === 'pl') && staticAptCs) {
    const dbApt = await getApartmentBySlugDB(staticAptCs.slug);
    const loc = dbApt ? localizeApartment(dbApt, locale) : null;
    staticApt = {
      ...staticAptCs,
      layout: layoutLabel(staticAptCs.layout, locale),
      totalArea: staticAptCs.totalArea.replace(',', '.'),
      description: loc?.description ?? staticAptCs.description,
      features: loc?.features?.length ? loc.features : staticAptCs.features,
    };
  }

  const T = {
    cs: {
        pending: 'Čeká na platbu',
        confirmed: 'Potvrzeno',
        cancelled: 'Zrušeno',
        yourApartment: 'Váš apartmán',
        apartmentAlt: 'Apartmán',
        arrival: 'Příjezd',
        departure: 'Odjezd',
        arrivalTime: 'od 15:00',
        departureTime: 'do 10:00',
        nights: (n: number) => (n === 1 ? 'noc' : n < 5 ? 'noci' : 'nocí'),
        guests: (n: number) => (n === 1 ? 'host' : n < 5 ? 'hosté' : 'hostů'),
        payTitle: 'Zaplaťte převodem',
        paySub: 'Potvrdíme do 24 h od přijetí platby',
        recipient: 'Příjemce',
        amount: 'Částka',
        message: 'Zpráva',
        qr: 'QR platba',
        bankMissing: 'Platební údaje teď nejde zobrazit. Napište nám prosím, pošleme vám je e-mailem:',
        afterPayment: 'Po odeslání platby vám zašleme potvrzení na',
        questions: 'Máte otázky?',
        paidTitle: 'Platba přijata · Rezervace potvrzena',
        paidSub: 'Těšíme se na vás!',
        doorCode: 'Kód ke dveřím',
        parking: 'Parkování',
        arrivalNote: 'Pokyny k příjezdu',
        about: 'O apartmánu',
        layout: 'Dispozice',
        area: 'Plocha',
        maxGuests: 'Max. hostů',
      },
    en: {
        pending: 'Awaiting payment',
        confirmed: 'Confirmed',
        cancelled: 'Cancelled',
        yourApartment: 'Your apartment',
        apartmentAlt: 'Apartment',
        arrival: 'Arrival',
        departure: 'Departure',
        arrivalTime: 'from 3:00 pm',
        departureTime: 'by 10:00 am',
        nights: (n: number) => (n === 1 ? 'night' : 'nights'),
        guests: (n: number) => (n === 1 ? 'guest' : 'guests'),
        payTitle: 'Pay by bank transfer',
        paySub: 'We will confirm within 24 hours of receiving your payment',
        recipient: 'Beneficiary',
        amount: 'Amount',
        message: 'Payment reference',
        qr: 'QR payment',
        bankMissing: 'Payment details cannot be shown right now. Please write to us and we will email them to you:',
        afterPayment: 'Once you have sent the payment, we will send a confirmation to',
        questions: 'Any questions?',
        paidTitle: 'Payment received · Reservation confirmed',
        paidSub: 'We look forward to welcoming you!',
        doorCode: 'Door code',
        parking: 'Parking',
        arrivalNote: 'Arrival instructions',
        about: 'About the apartment',
        layout: 'Layout',
        area: 'Floor area',
        maxGuests: 'Max. guests',
      },
    pl: {
        pending: 'Oczekuje na płatność',
        confirmed: 'Potwierdzono',
        cancelled: 'Anulowano',
        yourApartment: 'Państwa apartament',
        apartmentAlt: 'Apartament',
        arrival: 'Przyjazd',
        departure: 'Wyjazd',
        arrivalTime: 'od 15:00',
        departureTime: 'do 10:00',
        nights: (n: number) => plPlural(n, 'noc', 'noce', 'nocy'),
        guests: (n: number) => (n === 1 ? 'gość' : 'gości'),
        payTitle: 'Prosimy zapłacić przelewem bankowym',
        paySub: 'Potwierdzimy rezerwację w ciągu 24 godzin od otrzymania płatności',
        recipient: 'Odbiorca',
        amount: 'Kwota',
        message: 'Tytuł przelewu',
        qr: 'Płatność kodem QR',
        bankMissing: 'Danych do płatności nie można teraz wyświetlić. Prosimy o wiadomość, prześlemy je e-mailem:',
        afterPayment: 'Po wysłaniu płatności prześlemy potwierdzenie na adres',
        questions: 'Mają Państwo pytania?',
        paidTitle: 'Płatność otrzymana · Rezerwacja potwierdzona',
        paidSub: 'Cieszymy się na Państwa przyjazd!',
        doorCode: 'Kod do drzwi',
        parking: 'Parking',
        arrivalNote: 'Wskazówki dotyczące przyjazdu',
        about: 'O apartamencie',
        layout: 'Układ',
        area: 'Powierzchnia',
        maxGuests: 'Maks. gości',
      },
  };
  const t = T[locale];

  const isPending   = booking.status === 'pending';
  // completed = pobyt proběhl, host má dál vidět potvrzení i pokyny k příjezdu
  const isConfirmed = booking.status === 'confirmed' || booking.status === 'completed';
  const isCancelled = booking.status === 'cancelled';

  const reference   = `REZ-${params.token.slice(0, 8).toUpperCase()}`;
  const currency    = booking.currency ?? 'CZK';
  const amountCZK   = booking.total_amount_cents / 100;
  const amountStr   = amountCZK.toFixed(2) + (currency === 'EUR' ? ' EUR' : '');

  // QR kód pro platbu (pouze pending)
  const bank = isPending ? getBankDetails() : null;
  let qrDataUrl: string | null = null;
  if (bank) {
    try {
      qrDataUrl = await generatePaymentQR({
        iban: bank.iban,
        amount: amountCZK,
        currency,
        message: reference,
      });
    } catch { /* soft fail */ }
  }

  // Check-in info (admin nastavuje po potvrzení)
  const checkinInfo = booking.checkin_info as {
    wifi_name?: string;
    wifi_password?: string;
    door_code?: string;
    parking?: string;
    note?: string;
  } | null;

  const guestFullName = `${booking.guest_first_name} ${booking.guest_last_name}`;

  // Sazba a platební podmínky (DEC-046); starší rezervace je nemají (payment_due_at = null)
  const rt = RATE_TEXTS[locale];
  const rateType = isRateType(booking.rate_type) ? booking.rate_type : 'standard';
  const rateInfo = booking.payment_due_at
    ? {
        type: rateType,
        payNow: rateType !== 'standard' || !booking.free_cancellation_until,
        paymentDueAt: booking.payment_due_at as string,
        freeCancellationUntil: (booking.free_cancellation_until as string | null) ?? null,
      }
    : null;
  const terms = rateInfo ? rateTerms(rateInfo, locale) : null;
  const discountPct = Number(booking.discount_pct ?? 0);
  const dueText = rateInfo
    ? rateInfo.payNow || !rateInfo.freeCancellationUntil
      ? formatDue(rateInfo.paymentDueAt, locale, true)
      : formatDay(rateInfo.freeCancellationUntil, locale)
    : null;
  const isOverdue = isPending && !!rateInfo && Date.parse(rateInfo.paymentDueAt) < Date.now();

  return (
    <div className="min-h-screen bg-[#F4F6F8]">

      {/* TOP BAR */}
      <div className="bg-[#0B1626]">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 group">
            <svg viewBox="0 0 24 24" fill="none" className="w-5 h-5 text-[#C9A24D]">
              <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <span className="text-white/60 text-sm font-light tracking-widest uppercase group-hover:text-white/90 transition-colors">
              Pod Zlatým návrším
            </span>
          </Link>
          <span className="text-white/25 text-xs font-mono">{reference}</span>
        </div>
      </div>

      {/* HERO */}
      <div className="bg-[#0B1626]">
        <div className="max-w-2xl mx-auto px-4 pt-8 pb-6">
          {/* Status */}
          <div className="mb-5">
            {isPending && (
              <span className="inline-flex items-center gap-2 px-3 py-1.5 bg-amber-400/10 border border-amber-400/20 text-amber-300 text-[11px] tracking-wider uppercase rounded-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                {t.pending}
              </span>
            )}
            {isConfirmed && (
              <span className="inline-flex items-center gap-2 px-3 py-1.5 bg-green-400/10 border border-green-400/20 text-green-300 text-[11px] tracking-wider uppercase rounded-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-green-400" />
                {t.confirmed}
              </span>
            )}
            {isCancelled && (
              <span className="inline-flex items-center gap-2 px-3 py-1.5 bg-red-400/10 border border-red-400/20 text-red-300 text-[11px] tracking-wider uppercase rounded-sm">
                {t.cancelled}
              </span>
            )}
          </div>

          <h1 className="text-3xl md:text-4xl font-light text-white mb-1">
            {title ?? t.yourApartment}
          </h1>
          {staticApt && (
            <p className="text-white/35 text-sm">
              {TOWN[locale]} · {staticApt.layout} · {staticApt.totalArea}
            </p>
          )}
        </div>

        {/* Hero foto */}
        {heroImage && (
          <div className="relative h-56 md:h-80 overflow-hidden">
            <Image
              src={heroImage}
              alt={title ?? t.apartmentAlt}
              fill
              className="object-cover"
              priority
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B1626]/70 via-transparent to-transparent" />
          </div>
        )}
      </div>

      {/* CONTENT */}
      <div className="max-w-2xl mx-auto px-4 py-6 space-y-4">

        {/* TERMÍN */}
        <div className="bg-white border border-[#0B1626]/8 rounded-sm overflow-hidden">
          <div className="grid grid-cols-2 divide-x divide-[#0B1626]/6">
            <div className="px-5 py-5">
              <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-2">{t.arrival}</p>
              <p className="text-[11px] text-[#0B1626]/40 mb-0.5 capitalize">{fmtDay(booking.check_in, locale)}</p>
              <p className="text-[1.4rem] font-light text-[#0B1626] leading-none">{fmtShort(booking.check_in, locale)}</p>
              <p className="text-[11px] text-[#0B1626]/35 mt-2">{t.arrivalTime}</p>
            </div>
            <div className="px-5 py-5">
              <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-2">{t.departure}</p>
              <p className="text-[11px] text-[#0B1626]/40 mb-0.5 capitalize">{fmtDay(booking.check_out, locale)}</p>
              <p className="text-[1.4rem] font-light text-[#0B1626] leading-none">{fmtShort(booking.check_out, locale)}</p>
              <p className="text-[11px] text-[#0B1626]/35 mt-2">{t.departureTime}</p>
            </div>
          </div>
          <div className="px-5 py-3 bg-[#F4F6F8] border-t border-[#0B1626]/6 flex items-center justify-between">
            <span className="text-sm text-[#0B1626]/50">
              {booking.nights} {t.nights(booking.nights)}
              {' · '}
              {booking.guests_count} {t.guests(booking.guests_count)}
            </span>
            <span className="text-sm font-light text-[#0B1626]">{fmtAmount(booking.total_amount_cents, currency, locale)}</span>
          </div>
          {rateInfo && terms && (
            <div className="px-5 py-3 border-t border-[#0B1626]/6">
              <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-1">{rt.rate}</p>
              <p className="text-sm text-[#0B1626]">
                {rt.name[rateInfo.type]}
                {discountPct > 0 && <span className="ml-2 text-[11px] text-[#b8913c]">{rt.discountTag(discountPct)}</span>}
              </p>
              <p className="text-[11px] text-[#0B1626]/50 mt-0.5">{terms.cancellation}</p>
            </div>
          )}
        </div>

        {/* PLATBA — pending */}
        {isPending && (
          <div className="bg-white border border-[#C9A24D]/25 rounded-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-[#0B1626]/6 flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-[#0B1626]">{t.payTitle}</p>
                {dueText && (
                  <p className={`text-[12px] mt-0.5 ${isOverdue ? 'text-red-600' : 'text-[#0B1626]'}`}>
                    {DUE_TEXTS[locale].due(dueText)}
                  </p>
                )}
                <p className="text-[11px] text-[#0B1626]/40 mt-0.5">{t.paySub}</p>
              </div>
              <div className="w-8 h-8 rounded-full bg-[#C9A24D]/10 flex items-center justify-center">
                <svg className="w-4 h-4 text-[#C9A24D]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                </svg>
              </div>
            </div>

            {/* Bez BANK_IBAN žádné zástupné číslo účtu — host napíše a údaje dostane e-mailem */}
            {!bank && (
              <div className="px-5 py-3.5 bg-red-50 border-b border-red-100">
                <p className="text-[11px] text-red-700 leading-relaxed">
                  {t.bankMissing}{' '}
                  <a href={`mailto:${CONTACT_EMAIL}`} className="underline hover:text-red-900">{CONTACT_EMAIL}</a>
                </p>
              </div>
            )}

            {/* QR kód + údaje */}
            <div className="flex gap-0 divide-x divide-[#0B1626]/6">
              {/* Platební údaje */}
              <div className="flex-1 divide-y divide-[#0B1626]/5">
                {bank && (
                  <>
                    <div className="flex items-center justify-between px-5 py-3.5">
                      <div>
                        <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.recipient}</p>
                        <p className="text-sm text-[#0B1626]">{bank.name}</p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between px-5 py-3.5">
                      <div>
                        <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">IBAN</p>
                        <p className="text-sm text-[#0B1626] font-mono">{bank.iban}</p>
                      </div>
                      <CopyButton locale={locale} value={bank.iban.replace(/\s/g, '')} />
                    </div>
                  </>
                )}
                <div className="flex items-center justify-between px-5 py-3.5">
                  <div>
                    <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.amount}</p>
                    <p className="text-lg font-light text-[#0B1626]">{fmtAmount(booking.total_amount_cents, currency, locale)}</p>
                  </div>
                  <CopyButton locale={locale} value={amountStr} />
                </div>
                <div className="flex items-center justify-between px-5 py-3.5">
                  <div>
                    <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.message}</p>
                    <p className="text-sm text-[#0B1626] font-mono">{reference}</p>
                  </div>
                  <CopyButton locale={locale} value={reference} />
                </div>
              </div>

              {/* QR kód */}
              {qrDataUrl && (
                <div className="flex flex-col items-center justify-center px-5 py-4 gap-2 bg-white min-w-[120px]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qrDataUrl} alt={t.qr} width={100} height={100} className="rounded-sm" />
                  <p className="text-[9px] text-[#0B1626]/30 uppercase tracking-wider text-center">{t.qr}</p>
                </div>
              )}
            </div>

            {isOverdue && (
              <div className="px-5 py-3 bg-red-50 border-t border-red-100">
                <p className="text-[11px] text-red-700 leading-relaxed">{DUE_TEXTS[locale].overdue}</p>
              </div>
            )}
            <div className="px-5 py-3.5 bg-amber-50/70 border-t border-amber-100/80">
              <p className="text-[11px] text-amber-700 leading-relaxed">
                {t.afterPayment}{' '}
                <strong className="font-medium">{booking.guest_email}</strong>.
                {' '}{t.questions}{' '}
                <a href={`mailto:${CONTACT_EMAIL}`} className="underline hover:text-amber-900">
                  {CONTACT_EMAIL}
                </a>
              </p>
            </div>
          </div>
        )}

        {/* POTVRZENO */}
        {isConfirmed && (
          <div className="bg-white border border-green-200 rounded-sm overflow-hidden">
            <div className="px-5 py-4 flex items-center gap-3">
              <div className="w-9 h-9 rounded-full bg-green-100 flex items-center justify-center flex-shrink-0">
                <svg className="w-5 h-5 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <div>
                <p className="text-sm font-medium text-[#0B1626]">{t.paidTitle}</p>
                <p className="text-[11px] text-[#0B1626]/40 mt-0.5">{t.paidSub}</p>
              </div>
            </div>

            {/* Check-in info od admina */}
            {checkinInfo && Object.values(checkinInfo).some(Boolean) && (
              <div className="border-t border-[#0B1626]/6 divide-y divide-[#0B1626]/5">
                {checkinInfo.door_code && (
                  <div className="flex items-center justify-between px-5 py-3.5">
                    <div>
                      <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.doorCode}</p>
                      <p className="text-sm text-[#0B1626] font-mono font-medium">{checkinInfo.door_code}</p>
                    </div>
                    <CopyButton locale={locale} value={checkinInfo.door_code} />
                  </div>
                )}
                {checkinInfo.wifi_name && (
                  <div className="flex items-center justify-between px-5 py-3.5">
                    <div>
                      <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">Wi-Fi</p>
                      <p className="text-sm text-[#0B1626]">{checkinInfo.wifi_name}</p>
                      {checkinInfo.wifi_password && (
                        <p className="text-[11px] text-[#0B1626]/50 font-mono mt-0.5">{checkinInfo.wifi_password}</p>
                      )}
                    </div>
                    {checkinInfo.wifi_password && <CopyButton locale={locale} value={checkinInfo.wifi_password} />}
                  </div>
                )}
                {checkinInfo.parking && (
                  <div className="px-5 py-3.5">
                    <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.parking}</p>
                    <p className="text-sm text-[#0B1626]">{checkinInfo.parking}</p>
                  </div>
                )}
                {checkinInfo.note && (
                  <div className="px-5 py-3.5">
                    <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-0.5">{t.arrivalNote}</p>
                    <p className="text-sm text-[#0B1626]/70 leading-relaxed">{checkinInfo.note}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* O APARTMÁNU */}
        {staticApt && (
          <div className="bg-white border border-[#0B1626]/8 rounded-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-[#0B1626]/6">
              <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest">{t.about}</p>
            </div>
            <div className="px-5 py-4 flex flex-wrap gap-2 border-b border-[#0B1626]/5">
              {staticApt.features.map((f) => (
                <span key={f} className="px-3 py-1.5 bg-[#F4F6F8] text-[#0B1626]/60 text-[11px] rounded-sm">
                  {f}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-3 divide-x divide-[#0B1626]/5 border-b border-[#0B1626]/5">
              <div className="px-4 py-3">
                <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-1">{t.layout}</p>
                <p className="text-sm text-[#0B1626]">{staticApt.layout}</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-1">{t.area}</p>
                <p className="text-sm text-[#0B1626]">{staticApt.totalArea}</p>
              </div>
              <div className="px-4 py-3">
                <p className="text-[10px] text-[#0B1626]/35 uppercase tracking-widest mb-1">{t.maxGuests}</p>
                <p className="text-sm text-[#0B1626]">{staticApt.maxGuests}</p>
              </div>
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-[#0B1626]/55 leading-relaxed">{staticApt.description}</p>
            </div>
          </div>
        )}

        {/* ZPRÁVY */}
        {!isCancelled && (
          <MessagesThread token={params.token} guestName={guestFullName} locale={locale} />
        )}

        {/* KONTAKT */}
        <div className={`grid gap-3 ${RENTAL_PHONE ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {RENTAL_PHONE && (
          <a href={telHref(RENTAL_PHONE)}
            className="flex items-center gap-2.5 px-4 py-3.5 bg-white border border-[#0B1626]/8 rounded-sm text-sm text-[#0B1626] hover:border-[#0B1626]/25 transition-colors">
            <svg className="w-4 h-4 text-[#C9A24D] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
            </svg>
            {RENTAL_PHONE}
          </a>
          )}
          <a href={`mailto:${CONTACT_EMAIL}`}
            className="flex items-center gap-2.5 px-4 py-3.5 bg-white border border-[#0B1626]/8 rounded-sm text-sm text-[#0B1626] hover:border-[#0B1626]/25 transition-colors truncate">
            <svg className="w-4 h-4 text-[#C9A24D] flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
            <span className="truncate">{CONTACT_EMAIL}</span>
          </a>
        </div>

        {/* FOOTER */}
        <div className="text-center py-3">
          <p className="text-[11px] text-[#0B1626]/25">
            {reference} · Pod Zlatým návrším · {TOWN[locale]}
          </p>
          <Link href="/" className="text-[11px] text-[#C9A24D]/50 hover:text-[#C9A24D] transition-colors mt-1 inline-block">
            podzlatymnavrsim.cz
          </Link>
        </div>
      </div>
    </div>
  );
}
