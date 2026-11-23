import { AccountError } from '../accounts/accounts.ts';

// This build is Stage A: synthetic data only (spec 17.2). Real data waits for every Stage B gate, signed off by a person.
// There is deliberately no switch here. Moving to Stage B is a code change a person makes after PILOT_CHECKLIST.md is signed.
// Screen: any email address outside the reserved test domains (RFC 2606/6761) counts as real contact data.
// ponytail: email addresses only, in .eml and .txt. PDFs, spreadsheets and images are not read; add when OCR/text extraction runs at intake.
const RESERVED = /(^|\.)(test|example|invalid|localhost)$|^example\.(com|org|net)$/i;

export function refuseRealData(text: string): void {
  // Founder, 23 Nov 2026: for the owner's own end-to-end test. OFF unless the host sets it; it turns the screen off for everything, so it stays off for anyone but the owner.
  if (process.env.STAGE_A_ALLOW_REAL_DATA === '1') return;
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
    if (!RESERVED.test(m[1])) {
      throw new AccountError('This early version accepts synthetic test data only. This file seems to contain a real email address, so it was not stored.');
    }
  }
}
