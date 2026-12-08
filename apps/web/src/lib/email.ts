import { Resend } from 'resend';
import { formatMoney } from '@/lib/booking-engine/money';
import { formatDay, formatDue, RATE_TEXTS, rateTerms, type RateOffer, type RateType } from '@/lib/booking-engine/rates';

/** Podmínky sazby uložené u rezervace (DEC-046) — stačí pro e-maily */
export type EmailRate = Pick<RateOffer, 'type' | 'payNow' | 'paymentDueAt' | 'freeCancellationUntil' | 'listCents' | 'totalCents' | 'discountPct'>;

/** Splatnost pro e-mail: platba ihned = datum a čas, standard = den */
function dueLabel(rate: Pick<EmailRate, 'payNow' | 'paymentDueAt' | 'freeCancellationUntil'>, locale: EmailLocale): string {
  return rate.payNow || !rate.freeCancellationUntil
    ? formatDue(rate.paymentDueAt, locale, true)
    : formatDay(rate.freeCancellationUntil, locale);
}

function rateName(type: RateType, discountPct: number, locale: EmailLocale): string {
  const t = RATE_TEXTS[locale];
  return discountPct > 0 ? `${t.name[type]} (${t.discountTag(discountPct)})` : t.name[type];
}

function getResend() {
  return new Resend(process.env.RESEND_API_KEY ?? 'placeholder');
}

const FROM = process.env.EMAIL_FROM ?? 'noreply@podzlatymnavrsim.cz';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'info@podzlatymnavrsim.cz';
const BASE_URL = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ?? 'https://pzn-gra.vercel.app';

type EmailLocale = 'cs' | 'en' | 'pl';

function toEmailLocale(locale: string | undefined): EmailLocale {
  return locale === 'en' || locale === 'pl' ? locale : 'cs';
}

/** 1 noc · 2–4 noce (22–24 …) · 5+ nocy (12–14 …) */
function plNights(n: number): string {
  if (n === 1) return 'noc';
  const d = n % 10, dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'noce' : 'nocy';
}

function fmtMoney(cents: number, currency: string = 'CZK', locale: EmailLocale = 'cs') {
  // pl: 1250 € / 1500 CZK
  if (locale === 'pl') return formatMoney(cents, currency, 'pl');
  if (locale === 'en') {
    const amount = cents / 100;
    return amount.toLocaleString('en-GB', {
      style: 'currency',
      currency: currency === 'EUR' ? 'EUR' : 'CZK',
      minimumFractionDigits: currency === 'EUR' && !Number.isInteger(amount) ? 2 : 0,
      maximumFractionDigits: currency === 'EUR' ? 2 : 0,
    });
  }
  if (currency === 'EUR') {
    const amount = cents / 100;
    return amount.toLocaleString('cs-CZ', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 }) + ' €';
  }
  return (cents / 100).toLocaleString('cs-CZ') + ' Kč';
}
function fmtDate(d: string, locale: EmailLocale = 'cs') {
  return new Date(d + 'T12:00:00').toLocaleDateString(locale === 'en' ? 'en-GB' : locale === 'pl' ? 'pl-PL' : 'cs-CZ', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}

// ─── Shared layout ────────────────────────────────────────────────
function layout(content: string, locale: EmailLocale = 'cs') {
  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Pod Zlatým návrším</title>
</head>
<body style="margin:0;padding:0;background:#F4F6F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:40px 20px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr><td style="background:#0B1626;padding:28px 40px;">
          <p style="margin:0;color:#C9A24D;font-size:10px;letter-spacing:0.18em;text-transform:uppercase;">Pod Zlatým návrším</p>
          <p style="margin:4px 0 0;color:rgba(255,255,255,0.4);font-size:11px;">${locale === 'en' ? 'Špindlerův Mlýn · Krkonoše (Giant Mountains)' : locale === 'pl' ? 'Szpindlerowy Młyn · Karkonosze' : 'Špindlerův Mlýn · Krkonoše'}</p>
        </td></tr>

        <!-- Content -->
        <tr><td style="background:#ffffff;padding:40px;">
          ${content}
        </td></tr>

        <!-- Footer -->
        <tr><td style="padding:24px 40px;text-align:center;">
          <p style="margin:0;color:rgba(11,22,38,0.35);font-size:11px;">
            Pod Zlatým návrším · ${locale === 'pl' ? 'Szpindlerowy Młyn' : 'Špindlerův Mlýn'} ·
            <a href="${BASE_URL}" style="color:#C9A24D;text-decoration:none;">podzlatymnavrsim.cz</a>
          </p>
        </td></tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function btn(href: string, label: string) {
  return `<a href="${href}" style="display:inline-block;background:#C9A24D;color:#0B1626;text-decoration:none;padding:14px 28px;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;font-weight:600;">${label}</a>`;
}

function divider() {
  return `<div style="border-top:1px solid rgba(11,22,38,0.08);margin:28px 0;"></div>`;
}

function row(label: string, value: string) {
  return `<tr>
    <td style="padding:8px 0;color:rgba(11,22,38,0.4);font-size:11px;text-transform:uppercase;letter-spacing:0.1em;width:140px;">${label}</td>
    <td style="padding:8px 0;color:#0B1626;font-size:14px;">${value}</td>
  </tr>`;
}

// ─── 1. Host: Potvrzení přijetí rezervace ────────────────────────
export async function sendBookingReceivedEmail(params: {
  guestEmail: string;
  guestName: string;
  apartmentTitle: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestsCount: number;
  totalAmountCents: number;
  currency?: string;
  confirmationToken: string;
  bankIban: string;
  bankName: string;
  reference: string;
  /** Sazba a platební podmínky (DEC-046); starší volání bez ní */
  rate?: EmailRate;
  /** Jazyk rezervace (bookings.language) */
  locale?: EmailLocale;
}) {
  const locale: EmailLocale = toEmailLocale(params.locale);
  const rt = RATE_TEXTS[locale];
  const terms = params.rate ? rateTerms(params.rate, locale) : null;
  // ?lang= nastaví jazyk celého webu (hlavička, patička) i v prohlížeči bez cookie
  const cardUrl = `${BASE_URL}/rezervace/${params.confirmationToken}?lang=${locale}`;
  const T = {
    cs: {
        heading: 'Rezervace přijata',
        intro: `Děkujeme, ${params.guestName}. Vaši rezervaci jsme přijali a čekáme na platbu.`,
        checkIn: 'Příjezd',
        checkOut: 'Odjezd',
        stay: 'Délka pobytu',
        nights: `${params.nights} nocí`,
        guests: 'Počet hostů',
        total: 'Celková cena',
        reference: 'Reference',
        paymentTitle: 'Platební instrukce',
        recipient: 'Příjemce',
        amount: 'Částka',
        message: 'Zpráva',
        note: `Po přijetí platby vám zašleme potvrzení. Veškeré informace o rezervaci,
      QR kód pro platbu a komunikaci s námi najdete na vaší rezervační kartě.`,
        button: 'Otevřít rezervační kartu',
        questions: 'Máte otázky? Odpovíme na',
        subject: `Rezervace přijata — ${params.apartmentTitle}`,
      },
    en: {
        heading: 'Reservation received',
        intro: `Thank you, ${params.guestName}. We have received your reservation and are awaiting your payment.`,
        checkIn: 'Arrival',
        checkOut: 'Departure',
        stay: 'Length of stay',
        nights: `${params.nights} ${params.nights === 1 ? 'night' : 'nights'}`,
        guests: 'Guests',
        total: 'Total price',
        reference: 'Reference',
        paymentTitle: 'Payment instructions',
        recipient: 'Beneficiary',
        amount: 'Amount',
        message: 'Payment reference',
        note: `We will send you a confirmation once your payment has been received. All details of your reservation,
      the payment QR code and your messages with us can be found on your reservation card.`,
        button: 'Open reservation card',
        questions: 'Any questions? We will reply at',
        subject: `Reservation received — ${params.apartmentTitle}`,
      },
    pl: {
        heading: 'Rezerwacja przyjęta',
        intro: `Dziękujemy, ${params.guestName}. Przyjęliśmy Państwa rezerwację i oczekujemy na płatność.`,
        checkIn: 'Przyjazd',
        checkOut: 'Wyjazd',
        stay: 'Długość pobytu',
        nights: `${params.nights} ${plNights(params.nights)}`,
        guests: 'Liczba gości',
        total: 'Cena całkowita',
        reference: 'Numer referencyjny',
        paymentTitle: 'Instrukcje płatności',
        recipient: 'Odbiorca',
        amount: 'Kwota',
        message: 'Tytuł przelewu',
        note: `Po zaksięgowaniu płatności wyślemy Państwu potwierdzenie. Wszystkie informacje o rezerwacji,
      kod QR do płatności oraz korespondencję z nami znajdą Państwo na swojej karcie rezerwacji.`,
        button: 'Otwórz kartę rezerwacji',
        questions: 'Mają Państwo pytania? Odpowiemy pod adresem',
        subject: `Rezerwacja przyjęta — ${params.apartmentTitle}`,
      },
  };
  const t = T[locale];

  const html = layout(`
    <h1 style="margin:0 0 8px;font-size:26px;font-weight:300;color:#0B1626;">${t.heading}</h1>
    <p style="margin:0 0 28px;color:rgba(11,22,38,0.5);font-size:14px;">
      ${t.intro}
    </p>

    <table cellpadding="0" cellspacing="0" width="100%" style="background:#F4F6F8;border:1px solid rgba(11,22,38,0.08);padding:0;margin-bottom:28px;">
      <tr><td style="padding:20px 24px;">
        <p style="margin:0 0 16px;font-size:10px;color:rgba(11,22,38,0.4);text-transform:uppercase;letter-spacing:0.1em;">${params.apartmentTitle}</p>
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row(t.checkIn, fmtDate(params.checkIn, locale))}
          ${row(t.checkOut, fmtDate(params.checkOut, locale))}
          ${row(t.stay, t.nights)}
          ${row(t.guests, String(params.guestsCount))}
          ${row(t.total, fmtMoney(params.totalAmountCents, params.currency, locale))}
          ${params.rate ? row(rt.rate, rateName(params.rate.type, params.rate.discountPct, locale)) : ''}
          ${terms ? row(rt.cancellation, terms.cancellation) : ''}
          ${row(t.reference, `<code style="font-size:13px;">${params.reference}</code>`)}
        </table>
      </td></tr>
    </table>

    <h2 style="margin:0 0 16px;font-size:14px;font-weight:600;color:#0B1626;text-transform:uppercase;letter-spacing:0.08em;">${t.paymentTitle}</h2>
    <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
      ${row(t.recipient, params.bankName)}
      ${row('IBAN', `<code style="font-size:13px;">${params.bankIban}</code>`)}
      ${row(t.amount, `<strong>${fmtMoney(params.totalAmountCents, params.currency, locale)}</strong>`)}
      ${row(t.message, `<code style="font-size:13px;">${params.reference}</code>`)}
      ${params.rate ? row(rt.due, `<strong>${dueLabel(params.rate, locale)}</strong>`) : ''}
    </table>

    <p style="margin:0 0 24px;color:rgba(11,22,38,0.5);font-size:13px;line-height:1.6;">
      ${t.note}
    </p>

    ${btn(cardUrl, t.button)}

    ${divider()}
    <p style="margin:0;color:rgba(11,22,38,0.35);font-size:11px;">
      ${t.questions}
      <a href="mailto:info@podzlatymnavrsim.cz" style="color:#C9A24D;">info@podzlatymnavrsim.cz</a>
    </p>
  `, locale);

  return sendSafe({
    from: FROM,
    to: params.guestEmail,
    subject: t.subject,
    html,
  });
}

// ─── 2. Admin: Nová rezervace ─────────────────────────────────────
export async function sendAdminNewBookingEmail(params: {
  bookingId: string;
  guestName: string;
  guestEmail: string;
  guestPhone?: string | null;
  apartmentTitle: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  totalAmountCents: number;
  currency?: string;
  reference: string;
  fdmNote?: string | null;
  rate?: EmailRate;
  /** Jazyk hosta (bookings.language) — admin e-mail zůstává česky */
  guestLanguage?: EmailLocale;
}) {
  const adminUrl = `${BASE_URL}/admin/rezervace/${params.bookingId}`;

  const html = layout(`
    <h1 style="margin:0 0 8px;font-size:24px;font-weight:300;color:#0B1626;">Nová rezervace</h1>
    <p style="margin:0 0 28px;color:rgba(11,22,38,0.5);font-size:14px;">
      Přišla nová rezervace čekající na potvrzení platby.
    </p>

    <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
      ${row('Apartmán', params.apartmentTitle)}
      ${row('Host', `${params.guestName}<br/><span style="color:rgba(11,22,38,0.5)">${params.guestEmail}</span>${params.guestPhone ? `<br/><span style="color:rgba(11,22,38,0.5)">${params.guestPhone}</span>` : ''}`)}
      ${row('Příjezd', fmtDate(params.checkIn))}
      ${row('Odjezd', fmtDate(params.checkOut))}
      ${row('Nocí', String(params.nights))}
      ${row('Částka', fmtMoney(params.totalAmountCents, params.currency))}
      ${params.rate ? row('Sazba', rateName(params.rate.type, params.rate.discountPct, 'cs')) : ''}
      ${params.rate ? row('Splatnost', dueLabel(params.rate, 'cs')) : ''}
      ${row('Reference', `<code>${params.reference}</code>`)}
      ${row('Jazyk hosta', params.guestLanguage === 'en' ? 'EN' : params.guestLanguage === 'pl' ? 'PL' : 'CZ')}
      ${params.fdmNote ? row('Front Desk Master', params.fdmNote) : ''}
    </table>

    ${btn(adminUrl, 'Otevřít v adminu')}
  `);

  return sendSafe({
    from: FROM,
    to: ADMIN_EMAIL,
    subject: `Nová rezervace — ${params.apartmentTitle} (${params.reference})`,
    html,
  });
}

// ─── Admin: Zpráva z kontaktního formuláře ───────────────────────
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export async function sendAdminContactEmail(params: {
  leadId: string;
  name: string;
  email: string;
  phone?: string | null;
  message: string;
  language?: string;
}) {
  const adminUrl = `${BASE_URL}/admin/leads/${params.leadId}`;

  const html = layout(`
    <h1 style="margin:0 0 8px;font-size:24px;font-weight:300;color:#0B1626;">Nová zpráva z webu</h1>
    <p style="margin:0 0 28px;color:rgba(11,22,38,0.5);font-size:14px;">
      Kontaktní formulář na stránce Kontakt. Odpovězte přímo na e-mail odesílatele.
    </p>

    <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
      ${row('Jméno', esc(params.name))}
      ${row('E-mail', esc(params.email))}
      ${params.phone ? row('Telefon', esc(params.phone)) : ''}
      ${row('Jazyk', params.language === 'en' ? 'EN' : params.language === 'pl' ? 'PL' : 'CZ')}
    </table>

    <p style="margin:0 0 28px;color:#0B1626;font-size:15px;line-height:1.6;white-space:pre-wrap;">${esc(params.message)}</p>

    ${btn(adminUrl, 'Otevřít v adminu')}
  `);

  return sendSafe({
    from: FROM,
    to: ADMIN_EMAIL,
    replyTo: params.email,
    subject: `Zpráva z webu — ${params.name}`,
    html,
  });
}

// ─── 3. Host: Platba potvrzena ────────────────────────────────────
export async function sendBookingConfirmedEmail(params: {
  guestEmail: string;
  guestName: string;
  apartmentTitle: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  confirmationToken: string;
  reference: string;
  /** Jazyk rezervace (bookings.language) */
  locale?: EmailLocale;
}) {
  const locale: EmailLocale = toEmailLocale(params.locale);
  // ?lang= nastaví jazyk celého webu (hlavička, patička) i v prohlížeči bez cookie
  const cardUrl = `${BASE_URL}/rezervace/${params.confirmationToken}?lang=${locale}`;
  const T = {
    cs: {
        badge: '✓ Potvrzeno',
        heading: 'Rezervace potvrzena',
        intro: `Platbu jsme přijali. Těšíme se na vás, ${params.guestName}!`,
        checkIn: 'Příjezd',
        checkOut: 'Odjezd',
        from: 'od 15:00',
        until: 'do 10:00',
        stay: 'Délka pobytu',
        nights: `${params.nights} nocí`,
        note: `Na vaší rezervační kartě najdete všechny informace k příjezdu —
      kód ke dveřím, Wi-Fi a pokyny k parkování (doplníme před vaším příjezdem).`,
        button: 'Otevřít rezervační kartu',
        help: 'Potřebujete pomoc? Napište přímo na rezervační kartě nebo na',
        subject: `Potvrzení rezervace — ${params.apartmentTitle}`,
      },
    en: {
        badge: '✓ Confirmed',
        heading: 'Reservation confirmed',
        intro: `We have received your payment. We look forward to welcoming you, ${params.guestName}!`,
        checkIn: 'Arrival',
        checkOut: 'Departure',
        from: 'from 3:00 pm',
        until: 'by 10:00 am',
        stay: 'Length of stay',
        nights: `${params.nights} ${params.nights === 1 ? 'night' : 'nights'}`,
        note: `Your reservation card contains all the information you need for your arrival —
      the door code, Wi-Fi and parking instructions (we will add these before you arrive).`,
        button: 'Open reservation card',
        help: 'Need help? Write to us directly on your reservation card or at',
        subject: `Reservation confirmation — ${params.apartmentTitle}`,
      },
    pl: {
        badge: '✓ Potwierdzono',
        heading: 'Rezerwacja potwierdzona',
        intro: `Otrzymaliśmy Państwa płatność. Cieszymy się na Państwa przyjazd, ${params.guestName}!`,
        checkIn: 'Przyjazd',
        checkOut: 'Wyjazd',
        from: 'od 15:00',
        until: 'do 10:00',
        stay: 'Długość pobytu',
        nights: `${params.nights} ${plNights(params.nights)}`,
        note: `Na karcie rezerwacji znajdą Państwo wszystkie informacje potrzebne do przyjazdu —
      kod do drzwi, Wi-Fi i wskazówki dotyczące parkowania (uzupełnimy je przed Państwa przyjazdem).`,
        button: 'Otwórz kartę rezerwacji',
        help: 'Potrzebują Państwo pomocy? Prosimy napisać bezpośrednio na karcie rezerwacji lub na adres',
        subject: `Potwierdzenie rezerwacji — ${params.apartmentTitle}`,
      },
  };
  const t = T[locale];

  const html = layout(`
    <div style="margin-bottom:24px;">
      <div style="display:inline-flex;align-items:center;gap:8px;background:rgba(34,197,94,0.08);border:1px solid rgba(34,197,94,0.2);padding:8px 16px;margin-bottom:20px;">
        <span style="color:#16a34a;font-size:11px;text-transform:uppercase;letter-spacing:0.1em;font-weight:600;">${t.badge}</span>
      </div>
      <h1 style="margin:0 0 8px;font-size:26px;font-weight:300;color:#0B1626;">${t.heading}</h1>
      <p style="margin:0 0 28px;color:rgba(11,22,38,0.5);font-size:14px;">
        ${t.intro}
      </p>
    </div>

    <table cellpadding="0" cellspacing="0" width="100%" style="background:#F4F6F8;border:1px solid rgba(11,22,38,0.08);margin-bottom:28px;">
      <tr><td style="padding:20px 24px;">
        <p style="margin:0 0 16px;font-size:10px;color:rgba(11,22,38,0.4);text-transform:uppercase;letter-spacing:0.1em;">${params.apartmentTitle}</p>
        <table cellpadding="0" cellspacing="0" width="100%">
          ${row(t.checkIn, `${fmtDate(params.checkIn, locale)} <span style="color:rgba(11,22,38,0.4);font-size:12px;">${t.from}</span>`)}
          ${row(t.checkOut, `${fmtDate(params.checkOut, locale)} <span style="color:rgba(11,22,38,0.4);font-size:12px;">${t.until}</span>`)}
          ${row(t.stay, t.nights)}
        </table>
      </td></tr>
    </table>

    <p style="margin:0 0 24px;color:rgba(11,22,38,0.6);font-size:14px;line-height:1.6;">
      ${t.note}
    </p>

    ${btn(cardUrl, t.button)}

    ${divider()}
    <p style="margin:0;color:rgba(11,22,38,0.35);font-size:11px;">
      ${t.help}
      <a href="mailto:info@podzlatymnavrsim.cz" style="color:#C9A24D;">info@podzlatymnavrsim.cz</a>
    </p>
  `, locale);

  return sendSafe({
    from: FROM,
    to: params.guestEmail,
    subject: t.subject,
    html,
  });
}

// ─── 4. Host: Připomínka platby / platba po splatnosti (DEC-046) ──
export async function sendPaymentReminderEmail(params: {
  kind: 'reminder' | 'overdue';
  guestEmail: string;
  guestName: string;
  apartmentTitle: string;
  checkIn: string;
  checkOut: string;
  totalAmountCents: number;
  currency?: string;
  rate: Pick<EmailRate, 'payNow' | 'paymentDueAt' | 'freeCancellationUntil'>;
  confirmationToken: string;
  bankIban: string;
  bankName: string;
  reference: string;
  locale?: EmailLocale;
}) {
  const locale: EmailLocale = toEmailLocale(params.locale);
  const cardUrl = `${BASE_URL}/rezervace/${params.confirmationToken}?lang=${locale}`;
  const due = dueLabel(params.rate, locale);
  const amount = fmtMoney(params.totalAmountCents, params.currency, locale);
  const overdue = params.kind === 'overdue';
  const T = {
    cs: {
      heading: overdue ? 'Platbu jsme zatím neobdrželi' : 'Připomínka platby',
      intro: overdue
        ? `Dobrý den, ${params.guestName}, platba za vaši rezervaci byla splatná ${due} a zatím jsme ji neobdrželi. Pokud jste už zaplatili, nic nedělejte, potvrzení pošleme po připsání. Jinak prosím uhraďte co nejdříve, nezaplacenou rezervaci můžeme zrušit.`
        : `Dobrý den, ${params.guestName}, připomínáme platbu za vaši rezervaci. Uhraďte prosím ${amount} do ${due}. Tímto dnem také končí možnost bezplatného zrušení.`,
      stay: 'Pobyt',
      recipient: 'Příjemce',
      amount: 'Částka',
      message: 'Zpráva',
      due: 'Splatnost',
      button: 'Otevřít rezervační kartu (QR platba)',
      questions: 'Máte otázky? Odpovíme na',
      subject: overdue ? `Platba po splatnosti — ${params.reference}` : `Připomínka platby do ${due} — ${params.reference}`,
    },
    en: {
      heading: overdue ? 'We have not received your payment yet' : 'Payment reminder',
      intro: overdue
        ? `Dear ${params.guestName}, the payment for your reservation was due on ${due} and we have not received it yet. If you have already paid, there is nothing to do; we will confirm once it arrives. Otherwise please pay as soon as possible, as we may cancel an unpaid reservation.`
        : `Dear ${params.guestName}, this is a reminder to pay for your reservation. Please pay ${amount} by ${due}. Free cancellation also ends on this day.`,
      stay: 'Stay',
      recipient: 'Beneficiary',
      amount: 'Amount',
      message: 'Payment reference',
      due: 'Payment due',
      button: 'Open reservation card (QR payment)',
      questions: 'Any questions? We will reply at',
      subject: overdue ? `Payment overdue — ${params.reference}` : `Payment reminder, due ${due} — ${params.reference}`,
    },
    pl: {
      heading: overdue ? 'Nie otrzymaliśmy jeszcze płatności' : 'Przypomnienie o płatności',
      intro: overdue
        ? `Dzień dobry, ${params.guestName}, termin płatności za Państwa rezerwację upłynął ${due}, a płatność jeszcze do nas nie dotarła. Jeśli już Państwo zapłacili, nic nie trzeba robić — potwierdzimy po zaksięgowaniu. W przeciwnym razie prosimy o jak najszybszą wpłatę, nieopłaconą rezerwację możemy anulować.`
        : `Dzień dobry, ${params.guestName}, przypominamy o płatności za Państwa rezerwację. Prosimy o wpłatę ${amount} do ${due}. Tego dnia kończy się także możliwość bezpłatnego anulowania.`,
      stay: 'Pobyt',
      recipient: 'Odbiorca',
      amount: 'Kwota',
      message: 'Tytuł przelewu',
      due: 'Termin płatności',
      button: 'Otwórz kartę rezerwacji (płatność QR)',
      questions: 'Mają Państwo pytania? Odpowiemy pod adresem',
      subject: overdue ? `Płatność po terminie — ${params.reference}` : `Przypomnienie o płatności do ${due} — ${params.reference}`,
    },
  };
  const t = T[locale];

  const html = layout(`
    <h1 style="margin:0 0 8px;font-size:26px;font-weight:300;color:#0B1626;">${t.heading}</h1>
    <p style="margin:0 0 28px;color:rgba(11,22,38,0.6);font-size:14px;line-height:1.6;">${t.intro}</p>

    <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
      ${row(t.stay, `${params.apartmentTitle}<br/><span style="color:rgba(11,22,38,0.5)">${fmtDate(params.checkIn, locale)} – ${fmtDate(params.checkOut, locale)}</span>`)}
      ${row(t.recipient, params.bankName)}
      ${row('IBAN', `<code style="font-size:13px;">${params.bankIban}</code>`)}
      ${row(t.amount, `<strong>${amount}</strong>`)}
      ${row(t.message, `<code style="font-size:13px;">${params.reference}</code>`)}
      ${row(t.due, due)}
    </table>

    ${btn(cardUrl, t.button)}

    ${divider()}
    <p style="margin:0;color:rgba(11,22,38,0.35);font-size:11px;">
      ${t.questions}
      <a href="mailto:info@podzlatymnavrsim.cz" style="color:#C9A24D;">info@podzlatymnavrsim.cz</a>
    </p>
  `, locale);

  return sendSafe({ from: FROM, to: params.guestEmail, subject: t.subject, html });
}

// ─── 5. Admin: Rezervace po splatnosti (DEC-046) ──────────────────
export async function sendAdminPaymentOverdueEmail(params: {
  bookingId: string;
  guestName: string;
  guestEmail: string;
  apartmentTitle: string;
  checkIn: string;
  checkOut: string;
  totalAmountCents: number;
  currency?: string;
  rateType: RateType;
  rate: Pick<EmailRate, 'payNow' | 'paymentDueAt' | 'freeCancellationUntil'>;
  reference: string;
  fdmReservationCode?: string | null;
}) {
  const adminUrl = `${BASE_URL}/admin/rezervace/${params.bookingId}`;
  const html = layout(`
    <h1 style="margin:0 0 8px;font-size:24px;font-weight:300;color:#0B1626;">Rezervace po splatnosti</h1>
    <p style="margin:0 0 28px;color:rgba(11,22,38,0.5);font-size:14px;line-height:1.6;">
      Platba nedorazila do splatnosti (nebo ještě není v adminu potvrzená). Host dostal e-mail s upozorněním.
      Zkontrolujte účet; pokud platba nepřišla, rezervaci zrušte v adminu i ve Front Desk Master — termín je tam dál blokovaný.
    </p>
    <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom:28px;">
      ${row('Apartmán', params.apartmentTitle)}
      ${row('Host', `${params.guestName}<br/><span style="color:rgba(11,22,38,0.5)">${params.guestEmail}</span>`)}
      ${row('Termín', `${fmtDate(params.checkIn)} – ${fmtDate(params.checkOut)}`)}
      ${row('Částka', fmtMoney(params.totalAmountCents, params.currency))}
      ${row('Sazba', RATE_TEXTS.cs.name[params.rateType])}
      ${row('Splatnost', dueLabel(params.rate, 'cs'))}
      ${row('Reference', `<code>${params.reference}</code>`)}
      ${params.fdmReservationCode ? row('FDM', params.fdmReservationCode) : ''}
    </table>
    ${btn(adminUrl, 'Otevřít v adminu')}
  `);
  return sendSafe({
    from: FROM,
    to: ADMIN_EMAIL,
    subject: `Po splatnosti — ${params.apartmentTitle} (${params.reference})`,
    html,
  });
}

// ─── Soft-fail wrapper ────────────────────────────────────────────
async function sendSafe(params: { from: string; to: string; subject: string; html: string; replyTo?: string }) {
  try {
    const { error } = await getResend().emails.send(params);
    if (error) console.error('[email] Resend error:', error);
    else console.log('[email] Sent to:', params.to, '—', params.subject);
  } catch (err) {
    console.error('[email] Failed to send:', err);
  }
}
