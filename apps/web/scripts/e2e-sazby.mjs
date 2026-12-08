/**
 * Sazby a platební podmínky rezervací (DEC-046, migrace 029, lib/booking-engine/rates.ts).
 *
 *   příjezd za 0–2 dny  → online nelze (409, kontakt)
 *   příjezd za 3–14 dnů → jediná sazba Last minute: standardní cena, platba do 24 h, nevratná
 *   příjezd za 15+ dnů  → Standardní (zrušení zdarma a splatnost 14 dnů před příjezdem)
 *                         + Nevratná o X % levnější, jen když ji má apartmán zapnutou
 * Server cenu z klienta nebere: sazba, která pro termín neplatí, → 409.
 * Kalendář QA apartmánu FDM je v scripts/seed-qa.mjs (100 €/noc, den 40 = 150 €, dny 20–22 obsazené).
 */
import { admin, BASE, check, env, summary } from "./qa-env.mjs"

const APT_ID = "00000000-0000-4000-8000-000000000a02"
const SLUG = "qa-apartman-fdm"

const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Prague" })
const day = (n) => {
  const d = new Date(today + "T00:00:00Z")
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const quote = async (from, to) =>
  (await fetch(`${BASE}/api/v1/apartments/${SLUG}/availability?checkIn=${from}&checkOut=${to}`)).json()
const book = async (from, to, rateType, tag) => {
  const r = await fetch(`${BASE}/api/v1/bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", cookie: "NEXT_LOCALE=cs" },
    body: JSON.stringify({
      apartmentId: APT_ID, checkIn: from, checkOut: to, guests: 2, rateType,
      firstName: "QA", lastName: `Sazba ${tag}`, email: `qa-sazby-${tag}@seed.test`, gdprConsent: true,
    }),
  })
  return { status: r.status, json: await r.json().catch(() => ({})) }
}
const setNonrefundable = (enabled, pct = 12) =>
  admin.from("apartments").update({ nonrefundable_enabled: enabled, nonrefundable_discount_pct: pct }).eq("id", APT_ID)

await admin.from("bookings").delete().eq("apartment_id", APT_ID)
await setNonrefundable(false)

try {
  // ── Příjezd do 2 dnů ───────────────────────────────────────────────────────
  {
    const q = await quote(day(1), day(3))
    check("příjezd za 1 den: online zavřeno, žádná sazba", q.onlineClosed === true && q.rates?.length === 0, JSON.stringify(q))
    const b = await book(day(2), day(4), "standard", "zavreno")
    check("příjezd za 2 dny: rezervace odmítnuta 409", b.status === 409 && /osobně/.test(b.json.error ?? ""), `${b.status} ${JSON.stringify(b.json)}`)
  }

  // ── Last minute ────────────────────────────────────────────────────────────
  {
    const q = await quote(day(5), day(8))
    const lm = q.rates?.[0]
    check(
      "příjezd za 5 dnů: jediná sazba last minute za standardní cenu",
      q.rates?.length === 1 && lm.type === "last_minute" && lm.totalCents === 30000 && lm.payNow && lm.freeCancellationUntil === null,
      JSON.stringify(q.rates)
    )
  }

  // ── Standardní, nevratná vypnutá ───────────────────────────────────────────
  {
    const q = await quote(day(25), day(28))
    const std = q.rates?.[0]
    check(
      "příjezd za 25 dnů: standardní, zrušení zdarma a splatnost 14 dnů před příjezdem",
      q.rates?.length === 1 && std.type === "standard" && std.totalCents === 30000 && !std.payNow && std.freeCancellationUntil === day(11),
      JSON.stringify(q.rates)
    )
    const b = await book(day(25), day(28), "nonrefundable", "vypnuta")
    check("nevratná u apartmánu vypnutá → 409", b.status === 409, `${b.status} ${JSON.stringify(b.json)}`)
  }

  // ── Nevratná zapnutá (12 %) ────────────────────────────────────────────────
  await setNonrefundable(true, 12)
  {
    const q = await quote(day(25), day(28))
    const nr = q.rates?.find((r) => r.type === "nonrefundable")
    check("nevratná nabídnuta vedle standardní", q.rates?.length === 2 && q.rates[0].type === "standard", JSON.stringify(q.rates))
    check("nevratná o 12 % levnější, platba do 24 h, bez storna", nr?.totalCents === 26400 && nr.listCents === 30000 && nr.payNow && nr.freeCancellationUntil === null, JSON.stringify(nr))

    const lm = await quote(day(5), day(8))
    check("last minute ani se zapnutou nevratnou nenabízí slevu", lm.rates?.length === 1 && lm.rates[0].type === "last_minute", JSON.stringify(lm.rates))
    const bad = await book(day(5), day(8), "nonrefundable", "lm")
    check("nevratná v okně last minute → 409", bad.status === 409, `${bad.status} ${JSON.stringify(bad.json)}`)

    const before = Date.now()
    const b = await book(day(25), day(28), "nonrefundable", "nr")
    check("rezervace v nevratné sazbě založena", b.status === 200 && !!b.json.confirmationToken, `${b.status} ${JSON.stringify(b.json)}`)
    const { data: row } = await admin
      .from("bookings")
      .select("rate_type, total_amount_cents, list_amount_cents, discount_pct, payment_due_at, free_cancellation_until")
      .eq("confirmation_token", b.json.confirmationToken ?? "-")
      .maybeSingle()
    const dueH = row?.payment_due_at ? (Date.parse(row.payment_due_at) - before) / 3.6e6 : -1
    check(
      "otisk sazby u rezervace: cena po slevě, původní cena, splatnost 24 h",
      row?.rate_type === "nonrefundable" && row.total_amount_cents === 26400 && row.list_amount_cents === 30000 &&
        Number(row.discount_pct) === 12 && row.free_cancellation_until === null && dueH > 23.9 && dueH < 24.1,
      JSON.stringify(row)
    )
    const card = await fetch(`${BASE}/rezervace/${b.json.confirmationToken}`, { headers: { cookie: "NEXT_LOCALE=cs" } })
    const html = (await card.text()).replace(/<!-- -->/g, "")
    check("karta hosta: sazba a splatnost", card.status === 200 && html.includes("Nevratná sazba") && html.includes("Uhraďte prosím do"), String(card.status))
    check("karta hosta: žádné zástupné telefonní číslo", !html.includes("777 000 000"))
    check(
      "karta hosta: IBAN z BANK_IBAN, žádný zástupný účet",
      !html.includes("CZ00 0000") && (!env.BANK_IBAN || html.includes(env.BANK_IBAN.trim())),
      env.BANK_IBAN ? "" : "BANK_IBAN v QA env chybí"
    )

    const s = await book(day(44), day(47), "standard", "std")
    const { data: srow } = await admin
      .from("bookings")
      .select("rate_type, total_amount_cents, payment_due_at, free_cancellation_until")
      .eq("confirmation_token", s.json.confirmationToken ?? "-")
      .maybeSingle()
    check(
      "standardní rezervace: splatnost = konec bezplatného storna (14 dnů před příjezdem)",
      s.status === 200 && srow?.rate_type === "standard" && srow.free_cancellation_until === day(30) &&
        new Date(srow.payment_due_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Prague" }) === day(30),
      `${s.status} ${JSON.stringify(srow)}`
    )
  }

  // ── Cena „od“ ──────────────────────────────────────────────────────────────
  {
    const r = await fetch(`${BASE}/apartmany-spindleruv-mlyn-pronajem/${SLUG}`, { headers: { cookie: "NEXT_LOCALE=cs" } })
    const html = (await r.text()).replace(/<!-- -->/g, "")
    check("detail: cena od = nevratná, standardní pod ní", r.status === 200 && html.includes("nevratná sazba") && html.includes("standardní od 100"), String(r.status))
  }

  // ── Cron upomínek bez tajemství ────────────────────────────────────────────
  {
    const r = await fetch(`${BASE}/api/cron/payment-reminders`)
    check("cron upomínek bez CRON_SECRET → 401", r.status === 401, String(r.status))
  }
  // ── Cron upomínek: po splatnosti a den před splatností (e-maily jen 8–20 h Praha) ──
  const pragueHour = Number(new Date().toLocaleString("en-GB", { timeZone: "Europe/Prague", hour: "2-digit", hour12: false }))
  if (env.CRON_SECRET && pragueHour >= 8 && pragueHour < 20) {
    await admin.from("bookings").delete().eq("apartment_id", APT_ID)
    const base = {
      apartment_id: APT_ID, status: "pending", payment_method: "bank_transfer", nights: 3, guests_count: 2,
      guest_first_name: "QA", guest_email: "qa-sazby-cron@seed.test", total_amount_cents: 30000, currency: "EUR", language: "cs",
    }
    const { data: rows, error } = await admin.from("bookings").insert([
      { ...base, guest_last_name: "Po splatnosti", check_in: day(50), check_out: day(53), rate_type: "nonrefundable",
        payment_due_at: new Date(Date.now() - 3600e3).toISOString() },
      { ...base, guest_last_name: "Zítra splatná", check_in: day(54), check_out: day(57), rate_type: "standard",
        free_cancellation_until: day(1), payment_due_at: new Date(day(1) + "T21:59:59Z").toISOString() },
      { ...base, guest_last_name: "Daleko", check_in: day(58), check_out: day(61), rate_type: "standard",
        free_cancellation_until: day(44), payment_due_at: new Date(day(44) + "T21:59:59Z").toISOString() },
    ]).select("id, guest_last_name")
    check("cron: testovací rezervace založeny", !error && rows?.length === 3, error?.message ?? "")
    const r = await fetch(`${BASE}/api/cron/payment-reminders`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } })
    const j = await r.json().catch(() => ({}))
    const { data: after } = await admin.from("bookings").select("guest_last_name, payment_reminders_sent").eq("apartment_id", APT_ID)
    const sent = Object.fromEntries((after ?? []).map((b) => [b.guest_last_name, (b.payment_reminders_sent ?? []).join(",")]))
    check("cron upomínek: 200", r.status === 200, `${r.status} ${JSON.stringify(j)}`)
    check("po splatnosti → upozornění odesláno", sent["Po splatnosti"] === "overdue", JSON.stringify(sent))
    check("splatnost zítra → připomínka 1 den předem", sent["Zítra splatná"]?.includes("1d"), JSON.stringify(sent))
    check("splatnost za 44 dnů → zatím nic", sent["Daleko"] === "", JSON.stringify(sent))
    const r2 = await fetch(`${BASE}/api/cron/payment-reminders`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } })
    const j2 = await r2.json().catch(() => ({}))
    check("druhý běh nic znovu neposílá", r2.status === 200 && j2.sent === 0, JSON.stringify(j2))
  } else {
    console.log("· cron upomínek: přeskočeno (mimo 8–20 h nebo chybí CRON_SECRET)")
  }
} finally {
  await setNonrefundable(false)
  await admin.from("bookings").delete().eq("apartment_id", APT_ID)
}

summary()
