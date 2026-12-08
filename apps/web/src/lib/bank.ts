/**
 * Bankovní účet pro platby převodem (rezervace, karta hosta, upomínky).
 * Bez zástupné hodnoty: chybějící BANK_IBAN dřív na produkci tiše ukázal hostům
 * „CZ00 0000 …“ (plausible-env-fallback, CLAUDE.md PATTERNS_CONTRIB 2026-07).
 * Volající s null musí přestat (rezervace 503, cron 500) nebo účet nezobrazit.
 */
export interface BankDetails {
  iban: string;
  name: string;
}

export function getBankDetails(): BankDetails | null {
  const iban = process.env.BANK_IBAN?.trim();
  if (!iban) {
    console.error('[bank] Chybí BANK_IBAN — platební údaje nelze zobrazit ani odeslat');
    return null;
  }
  // Název příjemce není číslo účtu — výchozí jméno firmy je bezpečné
  return { iban, name: process.env.BANK_NAME?.trim() || 'Pod Zlatým návrším s.r.o.' };
}
