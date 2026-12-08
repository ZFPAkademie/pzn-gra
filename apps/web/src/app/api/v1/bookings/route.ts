import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase-server';
import { checkAvailability } from '@/lib/booking-engine/availability';
import { calculatePrice, getRateSettings } from '@/lib/booking-engine/pricing';
import { isRateType, quoteRates, RATE_TEXTS } from '@/lib/booking-engine/rates';
import { createBooking } from '@/lib/booking-engine/bookings';
import { sendBookingReceivedEmail, sendAdminNewBookingEmail } from '@/lib/email';
import { fdmGetAvailability, isFdmConfigured } from '@/lib/fdm/client';
import { pushBookingToFdm } from '@/lib/fdm/push';
import { getRequestLocaleFull } from '@/lib/i18n-server';
import {
  checkAntispam, clientIp, formMessages, isSpam, rateLimit, spamSignals, validateName, validatePhone,
} from '@/lib/forms/validation';
import { validateEmailDeliverable } from '@/lib/forms/validation.server';

import { getBankDetails } from '@/lib/bank';

const ERR = {
  cs: {
    missingField: 'Chybí povinné pole',
    notFound: 'Apartmán nenalezen',
    noPrice: 'Nelze vypočítat cenu',
    minNights: (n: number) => `Minimální délka pobytu jsou ${n} ${n === 1 ? 'noc' : n < 5 ? 'noci' : 'nocí'}`,
    notAvailable: 'Vybrané termíny nejsou volné',
    tooManyGuests: (n: number) => `Apartmán je nejvýše pro ${n} ${n === 1 ? 'osobu' : n <= 4 ? 'osoby' : 'osob'}`,
    createFailed: null as string | null,
    internal: 'Interní chyba serveru',
    paymentUnavailable: 'Online rezervace je dočasně nedostupná. Napište nám prosím na info@podzlatymnavrsim.cz.',
  },
  en: {
    missingField: 'A required field is missing',
    notFound: 'Apartment not found',
    noPrice: 'The price could not be calculated',
    minNights: (n: number) => `The minimum stay is ${n} ${n === 1 ? 'night' : 'nights'}`,
    notAvailable: 'The selected dates are not available',
    tooManyGuests: (n: number) => `The apartment sleeps at most ${n} ${n === 1 ? 'guest' : 'guests'}`,
    createFailed: 'The reservation could not be created' as string | null,
    internal: 'Internal server error',
    paymentUnavailable: 'Online booking is temporarily unavailable. Please write to us at info@podzlatymnavrsim.cz.',
  },
  pl: {
    missingField: 'Brak wymaganego pola',
    notFound: 'Nie znaleziono apartamentu',
    noPrice: 'Nie można obliczyć ceny',
    minNights: (n: number) => `Minimalna długość pobytu to ${n} ${plNights(n)}`,
    notAvailable: 'Wybrane terminy nie są dostępne',
    tooManyGuests: (n: number) => `Apartament mieści maksymalnie ${n} ${n === 1 ? 'osobę' : n <= 4 ? 'osoby' : 'osób'}`,
    createFailed: 'Nie udało się utworzyć rezerwacji' as string | null,
    internal: 'Wewnętrzny błąd serwera',
    paymentUnavailable: 'Rezerwacja online jest chwilowo niedostępna. Prosimy o kontakt: info@podzlatymnavrsim.cz.',
  },
};

/** 1 noc · 2–4 noce (22–24 …) · 5+ nocy (12–14 …) */
function plNights(n: number): string {
  if (n === 1) return 'noc';
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'noce' : 'nocy';
}

export async function POST(req: NextRequest) {
  const locale = getRequestLocaleFull();
  const e = ERR[locale];
  try {
    // Strop na IP: rezervace zapisuje do DB i do FDM. 10 za 10 min snese opakované pokusy
    // hosta (obsazený termín, překlep), ne smyčku bota.
    const limit = rateLimit(`bookings:${clientIp(req.headers)}`, { limit: 10, windowMs: 10 * 60 * 1000 });
    if (!limit.ok) {
      return NextResponse.json(
        { error: formMessages(locale).tooMany },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec ?? 600) } }
      );
    }

    // Bez účtu host nemá kam zaplatit — nic nezakládat (ani v FDM), ať chyba nezůstane skrytá
    const bank = getBankDetails();
    if (!bank) return NextResponse.json({ error: e.paymentUnavailable }, { status: 503 });

    const body = await req.json();
    const { apartmentId, checkIn, checkOut, guests, gdprConsent } = body;

    if (!apartmentId || !checkIn || !checkOut || !body.firstName || !body.lastName || !body.email || !gdprConsent) {
      return NextResponse.json({ error: e.missingField }, { status: 400 });
    }

    // Antispam (lib/forms): past + zjevný bot → obecná chyba. Falešný úspěch tu nejde
    // (klient přesměruje na kartu rezervace) a hlavně se nic nesmí zapsat do FDM.
    const userAgent = req.headers.get('user-agent');
    const trap = checkAntispam(body);
    const signals = spamSignals({ name: `${body.firstName} ${body.lastName}`, email: body.email, userAgent });
    if (!trap.ok || isSpam(signals)) {
      console.warn('[bookings] zahozeno jako spam:', trap.reason ?? signals.join(','));
      return NextResponse.json({ error: e.internal }, { status: 400 });
    }

    // Validace kontaktu — stejné funkce jako ve formuláři, tady závazně
    const firstNameCheck = validateName(body.firstName, { required: true, locale });
    const lastNameCheck = validateName(body.lastName, { required: true, locale });
    const emailCheck = await validateEmailDeliverable(body.email, { required: true, locale });
    const phoneCheck = validatePhone(body.phone, { locale });
    const invalid = [firstNameCheck, lastNameCheck, emailCheck, phoneCheck].find((c) => !c.ok);
    if (invalid) {
      return NextResponse.json({ error: invalid.error }, { status: 400 });
    }
    const firstName = firstNameCheck.normalized as string;
    const lastName = lastNameCheck.normalized as string;
    const email = emailCheck.normalized as string;
    const phone = phoneCheck.normalized;

    const admin = createSupabaseAdminClient();
    const { data: apartment } = await admin
      .from('apartments')
      .select('id, title, title_en, title_pl, slug, max_guests, base_price_cents, fdm_room_use_id')
      .eq('id', apartmentId)
      .eq('for_rent', true)
      .maybeSingle();

    if (!apartment) {
      return NextResponse.json({ error: e.notFound }, { status: 404 });
    }

    const price = await calculatePrice(apartmentId, checkIn, checkOut);
    if (!price) {
      return NextResponse.json({ error: e.noPrice }, { status: 500 });
    }

    // Počet hostů: apartmán pro 2 nesmí jít zarezervovat pro 4 (zpětná vazba správce 4. 11. 2026)
    const guestsCount = Number(guests ?? 1);
    if (!Number.isInteger(guestsCount) || guestsCount < 1 || (apartment.max_guests && guestsCount > apartment.max_guests)) {
      return NextResponse.json({ error: e.tooManyGuests(apartment.max_guests ?? 1) }, { status: 400 });
    }

    if (price.nights < price.minNights) {
      return NextResponse.json(
        { error: e.minNights(price.minNights) },
        { status: 400 }
      );
    }

    // Sazba (DEC-046): server znovu spočítá nabídku a vezme z ní zvolenou sazbu — cenu z klienta nebere
    const quote = quoteRates(
      price.breakdown.map((n) => ({ date: n.date, cents: n.pricePerNightCents })),
      checkIn,
      await getRateSettings(apartmentId)
    );
    if (quote.onlineClosed) {
      return NextResponse.json({ error: RATE_TEXTS[locale].closedTitle }, { status: 409 });
    }
    const requestedRate = isRateType(body.rateType) ? body.rateType : null;
    const offer = requestedRate ? quote.offers.find((o) => o.type === requestedRate) : quote.offers[0];
    if (!offer) {
      return NextResponse.json({ error: RATE_TEXTS[locale].unavailableRate }, { status: 409 });
    }

    const avail = await checkAvailability(apartmentId, checkIn, checkOut);
    if (!avail.available) {
      return NextResponse.json({ error: e.notAvailable }, { status: 409 });
    }

    // FDM je master: před zápisem ještě živá kontrola dostupnosti (soft fail → platí cache)
    const fdmLinked = !!apartment.fdm_room_use_id && isFdmConfigured();
    if (fdmLinked) {
      const lastNight = new Date(checkOut + 'T00:00:00Z');
      lastNight.setUTCDate(lastNight.getUTCDate() - 1);
      const live = await fdmGetAvailability(checkIn, lastNight.toISOString().slice(0, 10));
      if (live.ok) {
        const taken = live.data.some(
          (d) => d.roomUseId === apartment.fdm_room_use_id && d.date >= checkIn && d.date < checkOut && d.available < 1
        );
        if (taken) {
          return NextResponse.json({ error: e.notAvailable }, { status: 409 });
        }
      } else {
        console.warn('[bookings] FDM živá kontrola selhala, platí cache:', live.error);
      }
    }

    const booking = await createBooking({
      apartmentId,
      checkIn,
      checkOut,
      nights: price.nights,
      guestsCount,
      firstName,
      lastName,
      email,
      phone: phone ?? '',
      totalAmountCents: offer.totalCents,
      currency: price.currency,
      rate: offer,
      fdmLinked,
      gdprConsent,
      language: locale,
    });

    if (!booking.ok) {
      return NextResponse.json({ error: e.createFailed ?? booking.error }, { status: 500 });
    }

    console.log('[bookings] Rezervace vytvořena:', booking.bookingId, booking.confirmationToken);

    const reference = `REZ-${booking.confirmationToken.slice(0, 8).toUpperCase()}`;

    // Zápis do Front Desk Master — soft fail, výsledek v bookings.fdm_* (admin může poslat znovu)
    let fdmNote: string | null = null;
    if (fdmLinked) {
      const pushed = await pushBookingToFdm(booking.bookingId);
      fdmNote = pushed.ok ? `FDM: ${pushed.reservationCode}` : `FDM zápis selhal: ${pushed.error}`;
      if (!pushed.ok) console.error('[bookings] FDM push failed:', pushed.error);
    }

    // E-maily — soft-fail přes sendSafe. Musí se await-ovat: bez toho Vercel funkci po odeslání
    // odpovědi ukončí a požadavek na Resend se ztratí (host 4. 11. 2026 nedostal nic).
    await Promise.allSettled([
      sendBookingReceivedEmail({
        guestEmail: email,
        guestName: `${firstName} ${lastName}`,
        apartmentTitle:
          (locale === 'pl' ? apartment.title_pl ?? apartment.title_en : locale === 'en' ? apartment.title_en : null) ??
          apartment.title ??
          apartment.slug,
        checkIn,
        checkOut,
        nights: price.nights,
        guestsCount,
        totalAmountCents: offer.totalCents,
        currency: price.currency,
        rate: offer,
        confirmationToken: booking.confirmationToken,
        bankIban: bank.iban,
        bankName: bank.name,
        reference,
        locale,
      }),
      sendAdminNewBookingEmail({
        bookingId: booking.bookingId,
        guestName: `${firstName} ${lastName}`,
        guestEmail: email,
        guestPhone: phone ?? null,
        apartmentTitle: apartment.title ?? apartment.slug,
        checkIn,
        checkOut,
        nights: price.nights,
        totalAmountCents: offer.totalCents,
        currency: price.currency,
        rate: offer,
        reference,
        fdmNote,
        guestLanguage: locale,
      }),
    ]);

    return NextResponse.json({
      bookingId: booking.bookingId,
      confirmationToken: booking.confirmationToken,
    });
  } catch (err) {
    console.error('[bookings] POST error:', err);
    return NextResponse.json({ error: e.internal }, { status: 500 });
  }
}
