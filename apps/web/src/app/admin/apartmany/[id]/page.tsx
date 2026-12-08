/**
 * Admin Apartmán — detail správy
 * /admin/apartmany/[id]
 */

import { notFound, redirect } from 'next/navigation';
import Link from 'next/link';
import { isAdminAuthenticated } from '@/lib/admin-auth';
import { createSupabaseAdminClient } from '@/lib/supabase-server';
import { AdminNav } from '../../_components/admin-nav';
import { storagePathToUrl } from '@/data/apartment-images';
import {
  BasicInfoSection,
  FeaturesSection,
  PricingRulesSection,
  BlockedDatesSection,
  RecentBookingsSection,
  PhotosSection,
  RatesSection,
} from './detail-client';
import { getFdmPriceFrom } from '@/lib/booking-engine/pricing';
import { DEFAULT_NONREFUNDABLE_PCT } from '@/lib/booking-engine/rates';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: { id: string };
}

const statusLabels: Record<string, string> = {
  available: 'Volný',
  reserved: 'Rezervováno',
  sold: 'Prodáno',
};

const statusColors: Record<string, string> = {
  available: 'bg-green-100 text-green-700',
  reserved: 'bg-amber-100 text-amber-700',
  sold: 'bg-slate-100 text-slate-600',
};

export default async function AdminApartmanDetailPage({ params }: PageProps) {
  const isAuth = await isAdminAuthenticated();
  if (!isAuth) redirect('/admin/login');

  const { id } = params;
  const supabase = createSupabaseAdminClient();

  const [
    { data: apt },
    { data: pricingRules },
    { data: blockedDates },
    { data: bookings },
    { data: images },
  ] = await Promise.all([
    supabase
      .from('apartments')
      .select('id, slug, title, subtitle, unit, building, layout, area_m2, floor, max_guests, orientation, description, rooms, status, for_sale, for_rent, in_rental_program, base_price_cents, fdm_room_use_id, nonrefundable_enabled, nonrefundable_discount_pct, features, title_en, orientation_en, description_en, features_en, title_pl, orientation_pl, description_pl, features_pl')
      .eq('id', id)
      .maybeSingle(),
    supabase
      .from('pricing_rules')
      .select('id, name, start_date, end_date, price_per_night_cents, min_nights')
      .eq('apartment_id', id)
      .order('start_date', { ascending: true }),
    supabase
      .from('blocked_dates')
      .select('id, start_date, end_date, reason, source')
      .eq('apartment_id', id)
      .not('source', 'in', '("booking_com","airbnb")')
      .order('start_date', { ascending: true }),
    supabase
      .from('bookings')
      .select('id, confirmation_token, guest_first_name, guest_last_name, check_in, check_out, nights, total_amount_cents, status')
      .eq('apartment_id', id)
      .order('created_at', { ascending: false })
      .limit(5),
    supabase
      .from('apartment_images')
      .select('id, storage_path')
      .eq('apartment_id', id)
      .order('sort_order', { ascending: true }),
  ]);

  if (!apt) notFound();

  const priceFrom = apt.fdm_room_use_id ? await getFdmPriceFrom(apt.id) : null;

  const features: string[] = Array.isArray(apt.features) ? (apt.features as string[]) : [];
  const features_en: string[] = Array.isArray(apt.features_en) ? (apt.features_en as string[]) : [];
  const features_pl: string[] = Array.isArray(apt.features_pl) ? (apt.features_pl as string[]) : [];

  return (
    <div className="min-h-screen bg-stone">
      <AdminNav />

      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Breadcrumb + header */}
        <div className="mb-6">
          <Link href="/admin/apartmany" className="text-xs text-slate-400 hover:text-navy transition-colors">
            ← Zpět na Apartmány
          </Link>

          <div className="flex items-start justify-between mt-3">
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl font-light text-navy tracking-wide">
                  {apt.title ?? apt.slug}
                </h1>
                <span className={`text-xs px-2 py-0.5 rounded-full ${statusColors[apt.status] ?? 'bg-slate-100 text-slate-600'}`}>
                  {statusLabels[apt.status] ?? apt.status}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-1">slug: {apt.slug}</p>
            </div>

            <div className="flex gap-4 text-xs text-slate-500 mt-1">
              <span className={apt.for_sale ? 'text-navy' : 'text-slate-300'}>
                Prodej {apt.for_sale ? 'on' : 'off'}
              </span>
              <span className={apt.for_rent ? 'text-navy' : 'text-slate-300'}>
                Pronájem {apt.for_rent ? 'on' : 'off'}
              </span>
              <span className={apt.in_rental_program ? 'text-navy' : 'text-slate-300'}>
                Rental {apt.in_rental_program ? 'on' : 'off'}
              </span>
              <Link href="/admin/apartmany" className="text-slate-400 hover:text-navy transition-colors">
                Upravit přepínače →
              </Link>
            </div>
          </div>
        </div>

        {/* Sekce */}
        <BasicInfoSection apt={{ ...apt, features, features_en, features_pl }} />

        <FeaturesSection apt={{ ...apt, features, features_en, features_pl }} />

        <FeaturesSection apt={{ ...apt, features, features_en, features_pl }} lang="en" />

        {apt.for_rent && <FeaturesSection apt={{ ...apt, features, features_en, features_pl }} lang="pl" />}

        <PhotosSection
          apartmentId={id}
          images={(images ?? []).map((img) => ({
            id: img.id,
            storage_path: img.storage_path,
            url: storagePathToUrl(img.storage_path),
          }))}
        />

        <RatesSection
          aptId={id}
          enabled={!!apt.nonrefundable_enabled}
          discountPct={Number(apt.nonrefundable_discount_pct ?? DEFAULT_NONREFUNDABLE_PCT)}
          standardFromCents={priceFrom?.cents ?? null}
          currency={priceFrom?.currency ?? 'EUR'}
          forRent={!!apt.for_rent}
        />

        <PricingRulesSection
          aptId={id}
          rules={pricingRules ?? []}
        />

        <BlockedDatesSection
          aptId={id}
          blocks={(blockedDates ?? []).filter(b => b.source !== 'booking_com' && b.source !== 'airbnb')}
        />

        <RecentBookingsSection bookings={bookings ?? []} />
      </main>
    </div>
  );
}
