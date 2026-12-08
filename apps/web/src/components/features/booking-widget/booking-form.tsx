'use client';

import { useState } from 'react';
import { useLanguage } from '@/components/providers/language-provider';
import { trackConversion } from '@/components/features/site-analytics';
import { useAntispam } from '@/lib/forms/antispam';
import { EmailSuggestion } from '@/lib/forms/email-suggestion';
import { validateEmail, validateName, validatePhone } from '@/lib/forms/validation';
import type { RateType } from '@/lib/booking-engine/rates';

/** Polské množné číslo: 1 / 2–4 (mimo 12–14) / ostatní */
function plPlural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

const TEXTS = {
  cs: {
    gdprRequired: 'Pro pokračování je nutný souhlas se zpracováním osobních údajů.',
    createFailed: 'Nepodařilo se vytvořit rezervaci. Zkuste to prosím znovu.',
    unexpected: 'Nastala neočekávaná chyba. Zkuste to prosím znovu.',
    firstName: 'Jméno',
    firstNamePh: 'Jana',
    lastName: 'Příjmení',
    lastNamePh: 'Nováková',
    email: 'E-mail',
    emailPh: 'jana@email.cz',
    phone: 'Telefon',
    phonePh: '+420 777 000 000',
    guests: 'Počet hostů',
    guestOption: (n: number) => `${n} ${n === 1 ? 'host' : n < 5 ? 'hosté' : 'hostů'}`,
    consentBefore: 'Souhlasím se zpracováním osobních údajů pro účely rezervace a komunikace v souladu s',
    consentLink: 'zásadami ochrany osobních údajů',
    termsBefore: 'Odesláním rezervace souhlasíte s',
    termsLink: 'obchodními podmínkami',
    redirecting: 'Odesílám rezervaci…',
    submit: 'Odeslat rezervaci',
  },
  en: {
    gdprRequired: 'To continue, you must consent to the processing of your personal data.',
    createFailed: 'The reservation could not be created. Please try again.',
    unexpected: 'An unexpected error occurred. Please try again.',
    firstName: 'First name',
    firstNamePh: 'Jane',
    lastName: 'Surname',
    lastNamePh: 'Smith',
    email: 'Email',
    emailPh: 'jane@example.com',
    phone: 'Phone',
    phonePh: '+44 7700 900000',
    guests: 'Number of guests',
    guestOption: (n: number) => `${n} ${n === 1 ? 'guest' : 'guests'}`,
    consentBefore: 'I consent to the processing of my personal data for the purposes of the reservation and communication in accordance with the',
    consentLink: 'privacy policy',
    termsBefore: 'By submitting the booking, you agree to the',
    termsLink: 'terms and conditions',
    redirecting: 'Sending your reservation…',
    submit: 'Send reservation',
  },
  pl: {
    gdprRequired: 'Aby kontynuować, należy wyrazić zgodę na przetwarzanie danych osobowych.',
    createFailed: 'Nie udało się utworzyć rezerwacji. Prosimy spróbować ponownie.',
    unexpected: 'Wystąpił nieoczekiwany błąd. Prosimy spróbować ponownie.',
    firstName: 'Imię',
    firstNamePh: 'Anna',
    lastName: 'Nazwisko',
    lastNamePh: 'Kowalska',
    email: 'E-mail',
    emailPh: 'anna@example.pl',
    phone: 'Telefon',
    phonePh: '+48 600 000 000',
    guests: 'Liczba gości',
    guestOption: (n: number) => `${n} ${plPlural(n, 'gość', 'gości', 'gości')}`,
    consentBefore: 'Wyrażam zgodę na przetwarzanie moich danych osobowych w celu realizacji rezerwacji i komunikacji zgodnie z',
    consentLink: 'polityką prywatności',
    termsBefore: 'Wysyłając rezerwację, akceptujesz',
    termsLink: 'regulamin',
    redirecting: 'Wysyłanie rezerwacji…',
    submit: 'Wyślij rezerwację',
  },
};

interface Props {
  apartmentId: string;
  apartmentSlug: string;
  maxGuests: number;
  checkIn: string;
  checkOut: string;
  /** Zvolená sazba (DEC-046) — cenu a podmínky dopočítá server */
  rateType: RateType | null;
  onSuccess: (bookingId: string, checkoutUrl: string) => void;
  onError: (message: string) => void;
}

export function BookingForm({
  apartmentId,
  apartmentSlug,
  maxGuests,
  checkIn,
  checkOut,
  rateType,
  onSuccess,
  onError,
}: Props) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [guests, setGuests] = useState(2);
  const [gdpr, setGdpr] = useState(false);
  const [loading, setLoading] = useState(false);
  const { locale } = useLanguage();
  const t = TEXTS[locale];
  const antispam = useAntispam();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (!gdpr) {
      onError(t.gdprRequired);
      return;
    }

    // Stejné kontroly jako na serveru (lib/forms/validation) — hláška v jazyce rezervace
    const invalid = [
      validateName(firstName, { required: true, locale }),
      validateName(lastName, { required: true, locale }),
      validateEmail(email, { required: true, locale }),
      validatePhone(phone, { locale }),
    ].find((c) => !c.ok);
    if (invalid) {
      onError(invalid.error ?? t.createFailed);
      return;
    }

    setLoading(true);

    try {
      const res = await fetch('/api/v1/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apartmentId,
          checkIn,
          checkOut,
          rateType,
          guests,
          firstName,
          lastName,
          email,
          phone,
          gdprConsent: gdpr,
          ...antispam.payload(),
        }),
      });

      const json = await res.json();

      if (!res.ok) {
        onError(json.error ?? t.createFailed);
        return;
      }

      trackConversion('booking_submit', { guests });
      onSuccess(json.bookingId, json.confirmationToken);
    } catch {
      onError(t.unexpected);
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {antispam.fields}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-xs text-navy/50 uppercase tracking-widest mb-1.5">
            {t.firstName}
          </label>
          <input
            type="text"
            required
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            className="w-full px-4 py-3 bg-white border border-navy/20 text-navy text-sm focus:outline-none focus:border-navy transition-colors"
            placeholder={t.firstNamePh}
          />
        </div>
        <div>
          <label className="block text-xs text-navy/50 uppercase tracking-widest mb-1.5">
            {t.lastName}
          </label>
          <input
            type="text"
            required
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            className="w-full px-4 py-3 bg-white border border-navy/20 text-navy text-sm focus:outline-none focus:border-navy transition-colors"
            placeholder={t.lastNamePh}
          />
        </div>
      </div>

      <div>
        <label className="block text-xs text-navy/50 uppercase tracking-widest mb-1.5">
          {t.email}
        </label>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          className="w-full px-4 py-3 bg-white border border-navy/20 text-navy text-sm focus:outline-none focus:border-navy transition-colors"
          placeholder={t.emailPh}
        />
        <EmailSuggestion email={email} locale={locale} onAccept={setEmail} />
      </div>

      <div>
        <label className="block text-xs text-navy/50 uppercase tracking-widest mb-1.5">
          {t.phone}
        </label>
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="w-full px-4 py-3 bg-white border border-navy/20 text-navy text-sm focus:outline-none focus:border-navy transition-colors"
          placeholder={t.phonePh}
        />
      </div>

      <div>
        <label className="block text-xs text-navy/50 uppercase tracking-widest mb-1.5">
          {t.guests}
        </label>
        <select
          value={guests}
          onChange={(e) => setGuests(parseInt(e.target.value, 10))}
          className="w-full px-4 py-3 bg-white border border-navy/20 text-navy text-sm focus:outline-none focus:border-navy transition-colors"
        >
          {Array.from({ length: maxGuests }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {t.guestOption(n)}
            </option>
          ))}
        </select>
      </div>

      <div className="pt-2">
        <label className="flex items-start gap-3 cursor-pointer group">
          <input
            type="checkbox"
            checked={gdpr}
            onChange={(e) => setGdpr(e.target.checked)}
            className="mt-0.5 w-4 h-4 accent-navy cursor-pointer"
          />
          <span className="text-xs text-navy/60 leading-relaxed">
            {t.consentBefore}{' '}
            <a href="/ochrana-osobnich-udaju" className="underline hover:text-navy transition-colors" target="_blank">
              {t.consentLink}
            </a>
            .
          </span>
        </label>
        <p className="mt-3 pl-7 text-xs text-navy/60 leading-relaxed">
          {t.termsBefore}{' '}
          <a href="/obchodni-podminky" className="underline hover:text-navy transition-colors" target="_blank">
            {t.termsLink}
          </a>
          .
        </p>
      </div>

      <button
        type="submit"
        disabled={loading || !gdpr}
        className="w-full py-4 bg-[#C9A24D] text-[#0B1626] text-sm uppercase tracking-wider font-light hover:bg-[#b8913c] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loading ? (
          <span className="flex items-center justify-center gap-2">
            <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
            {t.redirecting}
          </span>
        ) : (
          t.submit
        )}
      </button>
    </form>
  );
}
