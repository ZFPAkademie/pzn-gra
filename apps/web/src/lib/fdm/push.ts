/**
 * Zápis rezervace z webu do Front Desk Master.
 * Volá se po založení lokální rezervace (route POST /api/v1/bookings) a ručně z adminu
 * (tlačítko „Odeslat do FDM"). Nikdy nehází — výsledek se ukládá do bookings.fdm_*.
 */

import { createSupabaseAdminClient } from '@/lib/supabase-server';
import { fdmCreateReservation, fdmGetRoomUses, isFdmConfigured } from './client';
import { FDM_NONREFUNDABLE_RATE_ID, FDM_STANDARD_RATE_ID } from './sync';
import { discountNightly, RATE_TEXTS, isRateType } from '@/lib/booking-engine/rates';

export type PushResult = { ok: true; reservationCode: string } | { ok: false; error: string };

export async function pushBookingToFdm(bookingId: string): Promise<PushResult> {
  const admin = createSupabaseAdminClient();

  const { data: b, error } = await admin
    .from('bookings')
    .select(
      'id, apartment_id, status, check_in, check_out, guests_count, guest_first_name, guest_last_name, guest_email, guest_phone, total_amount_cents, currency, notes, fdm_reservation_code, confirmation_token, rate_type, discount_pct, list_amount_cents, apartments ( slug, title, fdm_room_use_id )'
    )
    .eq('id', bookingId)
    .maybeSingle();

  if (error || !b) return { ok: false, error: error?.message ?? 'Rezervace nenalezena' };
  if (b.fdm_reservation_code) return { ok: true, reservationCode: b.fdm_reservation_code };

  const apt = Array.isArray(b.apartments) ? b.apartments[0] : b.apartments;
  const roomUseId = apt?.fdm_room_use_id as number | null | undefined;

  const fail = async (msg: string, status: 'failed' | 'skipped' = 'failed'): Promise<PushResult> => {
    await admin
      .from('bookings')
      .update({ fdm_sync_status: status, fdm_sync_error: msg, updated_at: new Date().toISOString() })
      .eq('id', bookingId);
    return { ok: false, error: msg };
  };

  if (!isFdmConfigured()) return fail('FDM_HOSTEL_ID není nastaveno', 'skipped');
  if (!roomUseId) return fail('Apartmán nemá namapovaný typ pokoje FDM', 'skipped');
  if (b.currency !== 'EUR') return fail(`Rezervace v měně ${b.currency}, FDM účtuje v EUR`, 'skipped');
  if (b.status === 'cancelled') return fail('Zrušená rezervace se do FDM neposílá', 'skipped');

  const reference = `REZ-${String(b.confirmation_token).slice(0, 8).toUpperCase()}`;
  const rateType = isRateType(b.rate_type) ? b.rate_type : 'standard';
  const discountPct = Number(b.discount_pct ?? 0);
  const rateNote = `Sazba: ${RATE_TEXTS.cs.name[rateType]}${discountPct > 0 ? ` (−${discountPct} %)` : ''}${
    rateType === 'standard' ? ', zrušení zdarma do 14 dnů před příjezdem' : ', nevratná, platba do 24 h'
  }`;
  const buildNote = (extra?: string) =>
    [
      `Web podzlatymnavrsim.cz, ref. ${reference}`,
      'Platba bankovním převodem přes web.',
      rateNote,
      extra ?? '',
      b.notes ? `Poznámka hosta: ${b.notes}` : '',
    ]
      .filter(Boolean)
      .join(' | ');

  // Název typu pokoje přesně jak ho vede FDM (formulář FDM posílá tentýž)
  const roomUses = await fdmGetRoomUses();
  const roomUseName =
    (roomUses.ok ? roomUses.data.find((r) => r.Id === roomUseId)?.Name : undefined) ?? `${apt?.title ?? apt?.slug ?? ''}`;

  // Ceny po nocích z cache FDM — FDM chce každou noc zvlášť (součet musí sedět s total, jinak rovnoměrně)
  const { data: nightRows } = await admin
    .from('fdm_calendar')
    .select('date, price_cents')
    .eq('apartment_id', b.apartment_id)
    .gte('date', b.check_in)
    .lt('date', b.check_out);
  const listNightly = (nightRows ?? [])
    .filter((n) => n.price_cents != null)
    .map((n) => ({ date: n.date as string, cents: n.price_cents as number }));
  // Nevratná sazba: stejná sleva po nocích jako na webu (rates.ts), ať součet sedí s cenou rezervace
  const paidNightly = discountPct > 0 ? discountNightly(listNightly, discountPct) : listNightly;
  const toFdm = (rows: { date: string; cents: number }[]) => rows.map((n) => ({ date: n.date, price: n.cents / 100 }));

  const base = {
    roomUseId,
    roomUseName,
    checkIn: b.check_in,
    checkOut: b.check_out,
    guests: b.guests_count ?? 1,
    guest: {
      firstName: b.guest_first_name,
      lastName: b.guest_last_name,
      email: b.guest_email,
      phone: b.guest_phone ?? undefined,
    },
  };

  let res = await fdmCreateReservation({
    ...base,
    rateId: rateType === 'nonrefundable' ? FDM_NONREFUNDABLE_RATE_ID : FDM_STANDARD_RATE_ID,
    totalPrice: (b.total_amount_cents ?? 0) / 100,
    nightly: toFdm(paidNightly),
    note: buildNote(),
  });
  let fallbackNote = '';

  // Nevratnou sazbu z webu FDM odmítlo (server vrátil chybu, nic nevzniklo) → zapsat jako
  // Standard Rate s ověřeným tělem a skutečnou částku do poznámky; správce cenu v FDM upraví.
  if (!res.ok && rateType === 'nonrefundable' && /HTTP 4\d\d/.test(res.error)) {
    console.warn('[fdm-push] Non-Refundable Rate odmítnuta, zkouším Standard Rate:', res.error);
    const paid = ((b.total_amount_cents ?? 0) / 100).toFixed(2);
    res = await fdmCreateReservation({
      ...base,
      rateId: FDM_STANDARD_RATE_ID,
      totalPrice: listNightly.reduce((a, n) => a + n.cents, 0) / 100,
      nightly: toFdm(listNightly),
      note: buildNote(`POZOR: zapsáno jako Standard Rate, host platí ${paid} ${b.currency} (nevratná sazba)`),
    });
    fallbackNote = ' (nevratná jako Standard Rate — upravit cenu v FDM)';
  }

  if (!res.ok) return fail(res.error);
  console.log('[fdm-push] pokusy:', res.attempts.join(' | '));

  const code = res.data?.ReservationCode ? String(res.data.ReservationCode) : null;
  if (!code) return fail(`FDM nevrátilo ReservationCode: ${JSON.stringify(res.data).slice(0, 200)}`);

  await admin
    .from('bookings')
    .update({
      fdm_reservation_code: code,
      fdm_guest_account_id: res.data?.GuestAccountId != null ? String(res.data.GuestAccountId) : null,
      fdm_sync_status: 'synced',
      fdm_sync_error: `OK varianta ${res.data._variant}${fallbackNote}`,
      fdm_synced_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId);

  return { ok: true, reservationCode: code };
}
