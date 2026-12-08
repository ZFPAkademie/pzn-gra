import { createSupabaseAdminClient } from '@/lib/supabase-server';
import type { RateOffer } from './rates';

export interface CreateBookingData {
  apartmentId: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  guestsCount: number;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  totalAmountCents: number;
  currency?: 'CZK' | 'EUR';
  /** Zvolená sazba a její podmínky (DEC-046) — uloží se jako otisk k rezervaci */
  rate?: RateOffer;
  /** true = apartmán je napojen na Front Desk Master, rezervace se tam má zapsat */
  fdmLinked?: boolean;
  gdprConsent: boolean;
  /** Jazyk hosta (cookie NEXT_LOCALE při odeslání) — podle něj e-maily a karta rezervace */
  language?: 'cs' | 'en' | 'pl';
}

export async function createBooking(
  data: CreateBookingData
): Promise<{ ok: true; bookingId: string; confirmationToken: string } | { ok: false; error: string }> {
  const admin = createSupabaseAdminClient();

  const { data: booking, error } = await admin
    .from('bookings')
    .insert({
      apartment_id: data.apartmentId,
      status: 'pending',
      payment_method: 'bank_transfer',
      check_in: data.checkIn,
      check_out: data.checkOut,
      nights: data.nights,
      guest_first_name: data.firstName,
      guest_last_name: data.lastName,
      guest_email: data.email,
      guest_phone: data.phone,
      guests_count: data.guestsCount,
      total_amount_cents: data.totalAmountCents,
      currency: data.currency ?? 'CZK',
      fdm_sync_status: data.fdmLinked ? 'pending' : 'skipped',
      language: data.language ?? 'cs',
      ...(data.rate
        ? {
            rate_type: data.rate.type,
            discount_pct: data.rate.discountPct,
            list_amount_cents: data.rate.listCents,
            payment_due_at: data.rate.paymentDueAt,
            free_cancellation_until: data.rate.freeCancellationUntil,
          }
        : {}),
    })
    .select('id, confirmation_token')
    .single();

  if (error || !booking) {
    console.error('[bookings] createBooking error:', error);
    return { ok: false, error: error?.message ?? 'Nepodařilo se vytvořit rezervaci' };
  }

  return { ok: true, bookingId: booking.id, confirmationToken: booking.confirmation_token };
}

export async function getBookingByToken(token: string) {
  const admin = createSupabaseAdminClient();

  const { data, error } = await admin
    .from('bookings')
    .select(`
      id,
      status,
      payment_method,
      check_in,
      check_out,
      nights,
      guest_first_name,
      guest_last_name,
      guest_email,
      guests_count,
      total_amount_cents,
      currency,
      fdm_reservation_code,
      confirmation_token,
      checkin_info,
      language,
      rate_type,
      discount_pct,
      list_amount_cents,
      payment_due_at,
      free_cancellation_until,
      created_at,
      apartments (
        id,
        slug,
        title,
        title_en,
        title_pl
      )
    `)
    .eq('confirmation_token', token)
    .maybeSingle();

  if (error) {
    console.error('[bookings] getBookingByToken error:', error);
    return null;
  }

  return data;
}

export async function getBookingById(id: string) {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('bookings')
    .select('id, status, apartment_id, check_in, check_out')
    .eq('id', id)
    .maybeSingle();
  if (error) {
    console.error('[bookings] getBookingById error:', error);
    return null;
  }
  return data;
}

export async function confirmBookingPayment(
  bookingId: string,
  stripePaymentIntentId?: string
): Promise<{ ok: boolean; error?: string }> {
  const admin = createSupabaseAdminClient();

  const { error } = await admin
    .from('bookings')
    .update({
      status: 'confirmed',
      paid_at: new Date().toISOString(),
      ...(stripePaymentIntentId ? { stripe_payment_intent_id: stripePaymentIntentId } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', bookingId);

  if (error) {
    console.error('[bookings] confirmBookingPayment error:', error);
    return { ok: false, error: error.message };
  }

  return { ok: true };
}
