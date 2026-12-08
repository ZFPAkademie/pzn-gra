import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron-run';
import { createSupabaseAdminClient } from '@/lib/supabase-server';
import { sendAdminPaymentOverdueEmail, sendPaymentReminderEmail } from '@/lib/email';
import { addDays, nightsBetween, todayPrague } from '@/lib/booking-engine/dates';
import { isRateType } from '@/lib/booking-engine/rates';

// Build nemá routu renderovat staticky (DynamicServerError → falešný řádek v cron_runs, Vibekodex SHIP-04)
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Upomínky plateb (DEC-046) — Vercel Cron každou hodinu, e-maily jen přes den (8–20 h Praha).
 *  - standardní sazba (splatnost 14 dnů před příjezdem): připomínka 7 dnů a 1 den před splatností
 *  - po splatnosti (všechny sazby): e-mail hostovi + správci, jednou
 * Rezervaci neruší — zrušení v FDM web zatím neumí, rozhoduje správce.
 * Odeslané upomínky v bookings.payment_reminders_sent ('7d', '1d', 'overdue').
 */
const BANK_IBAN = process.env.BANK_IBAN ?? '';
const BANK_NAME = process.env.BANK_NAME ?? 'Pod Zlatým návrším s.r.o.';

function pragueHour(now: Date): number {
  return Number(now.toLocaleString('en-GB', { timeZone: 'Europe/Prague', hour: '2-digit', hour12: false }));
}

async function handler(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = new Date();
  const hour = pragueHour(now);
  if (hour < 8 || hour >= 20) {
    return NextResponse.json({ ok: true, processed: 0, sent: 0, skipped: 0, note: `mimo denní dobu (${hour} h)` });
  }
  if (!BANK_IBAN) {
    // Bez účtu nemá upomínka smysl — chybu nechat vybouchnout (plausible-env-fallback)
    return NextResponse.json({ error: 'Chybí BANK_IBAN' }, { status: 500 });
  }

  const admin = createSupabaseAdminClient();
  const { data: rows, error } = await admin
    .from('bookings')
    .select(
      'id, status, paid_at, rate_type, payment_due_at, free_cancellation_until, payment_reminders_sent, created_at, check_in, check_out, total_amount_cents, currency, guest_email, guest_first_name, guest_last_name, confirmation_token, language, fdm_reservation_code, apartments ( title, title_en, title_pl, slug )'
    )
    .eq('status', 'pending')
    .is('paid_at', null)
    .not('payment_due_at', 'is', null);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const today = todayPrague();
  let sent = 0;
  let failed = 0;

  for (const b of rows ?? []) {
    const already = new Set<string>((b.payment_reminders_sent as string[] | null) ?? []);
    const due = new Date(b.payment_due_at as string);
    const rateType = isRateType(b.rate_type) ? b.rate_type : 'standard';
    const deferred = rateType === 'standard' && !!b.free_cancellation_until;
    const locale = b.language === 'en' ? 'en' : b.language === 'pl' ? 'pl' : 'cs';
    const apt = (Array.isArray(b.apartments) ? b.apartments[0] : b.apartments) as
      | { title?: string | null; title_en?: string | null; title_pl?: string | null; slug?: string }
      | null;
    const aptTitle =
      (locale === 'pl' ? apt?.title_pl ?? apt?.title_en : locale === 'en' ? apt?.title_en : null) ?? apt?.title ?? apt?.slug ?? '';
    const reference = `REZ-${String(b.confirmation_token).slice(0, 8).toUpperCase()}`;
    const rate = {
      payNow: !deferred,
      paymentDueAt: b.payment_due_at as string,
      freeCancellationUntil: (b.free_cancellation_until as string | null) ?? null,
    };
    const guest = {
      guestEmail: b.guest_email as string,
      guestName: `${b.guest_first_name} ${b.guest_last_name}`,
      apartmentTitle: aptTitle,
      checkIn: b.check_in as string,
      checkOut: b.check_out as string,
      totalAmountCents: b.total_amount_cents as number,
      currency: (b.currency as string) ?? 'EUR',
      rate,
      confirmationToken: b.confirmation_token as string,
      bankIban: BANK_IBAN,
      bankName: BANK_NAME,
      reference,
      locale: locale as 'cs' | 'en' | 'pl',
    };

    const add: string[] = [];
    try {
      if (due.getTime() <= now.getTime()) {
        if (!already.has('overdue')) {
          await Promise.allSettled([
            sendPaymentReminderEmail({ kind: 'overdue', ...guest }),
            sendAdminPaymentOverdueEmail({
              bookingId: b.id as string,
              guestName: guest.guestName,
              guestEmail: guest.guestEmail,
              apartmentTitle: apt?.title ?? apt?.slug ?? '',
              checkIn: guest.checkIn,
              checkOut: guest.checkOut,
              totalAmountCents: guest.totalAmountCents,
              currency: guest.currency,
              rateType,
              rate,
              reference,
              fdmReservationCode: (b.fdm_reservation_code as string | null) ?? null,
            }),
          ]);
          add.push('overdue');
        }
      } else if (deferred) {
        const dueDate = b.free_cancellation_until as string;
        const daysLeft = nightsBetween(today, dueDate);
        const bookedDate = String(b.created_at).slice(0, 10);
        if (daysLeft <= 1 && !already.has('1d')) {
          await sendPaymentReminderEmail({ kind: 'reminder', ...guest });
          add.push('1d', '7d');
        } else if (daysLeft <= 7 && !already.has('7d') && bookedDate < addDays(dueDate, -7)) {
          // jen když rezervace vznikla dřív než týden před splatností (jinak host podmínky má čerstvě v e-mailu)
          await sendPaymentReminderEmail({ kind: 'reminder', ...guest });
          add.push('7d');
        }
      }
    } catch (e) {
      failed++;
      console.error('[cron/payment-reminders]', b.id, e);
      continue;
    }

    if (add.length) {
      const next = Array.from(new Set([...Array.from(already), ...add]));
      const { error: upErr } = await admin.from('bookings').update({ payment_reminders_sent: next }).eq('id', b.id);
      if (upErr) {
        failed++;
        console.error('[cron/payment-reminders] zápis upomínky:', upErr.message);
      } else sent++;
    }
  }

  return NextResponse.json({ ok: true, processed: rows?.length ?? 0, sent, failed });
}

// Evidence běhu do cron_runs (Vibekodex SHIP-04)
export const GET = withCronRun('payment-reminders', handler);
