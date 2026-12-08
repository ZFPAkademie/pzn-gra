/**
 * Kontakt pro hosty pronájmu (rezervační karta, příjezd do 2 dnů ve widgetu).
 * Telefon pronájmu zatím není potvrzený (PROJECT_SNAPSHOT „Další krok“ 10) — bere se
 * z NEXT_PUBLIC_RENTAL_PHONE; prázdný = telefon se nezobrazí, zůstane e-mail.
 * Žádné zástupné číslo (anti-pattern plausible-env-fallback).
 */
export const RENTAL_EMAIL = 'info@podzlatymnavrsim.cz';
export const RENTAL_PHONE: string | null = process.env.NEXT_PUBLIC_RENTAL_PHONE?.trim() || null;

export function telHref(phone: string): string {
  return `tel:${phone.replace(/\s/g, '')}`;
}
