import { describe, expect, it } from 'vitest';
import {
  addPaise,
  apportion,
  basisPoints,
  formatINR,
  multiplyPaise,
  paise,
  roundHalfUp,
  roundToRupee,
  rupeesToPaise,
  splitCgstSgst,
  taxOn,
} from './money.js';

describe('paise', () => {
  it('rejects non-integers — money is never fractional paise', () => {
    expect(() => paise(10.5)).toThrow(RangeError);
  });

  it('rejects unsafe integers', () => {
    expect(() => paise(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });

  it('accepts zero and negatives (reversals exist)', () => {
    expect(paise(0)).toBe(0);
    expect(paise(-45050)).toBe(-45050);
  });
});

describe('rupeesToPaise', () => {
  it.each([
    [450.5, 45050],
    [0.01, 1],
    [1, 100],
    [1234.56, 123456],
  ])('converts ₹%s to %s paise', (rupees, expected) => {
    expect(rupeesToPaise(rupees)).toBe(expected);
  });

  it('survives binary floating point representation', () => {
    // 0.1 + 0.2 === 0.30000000000000004 — the classic trap.
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30);
  });

  it('rejects sub-paisa precision rather than silently truncating', () => {
    expect(() => rupeesToPaise(1.005)).toThrow(RangeError);
  });
});

describe('roundHalfUp', () => {
  it('rounds halves away from zero, symmetrically', () => {
    expect(roundHalfUp(0.5)).toBe(1);
    expect(roundHalfUp(-0.5)).toBe(-1);
    expect(roundHalfUp(1.5)).toBe(2);
    expect(roundHalfUp(-1.5)).toBe(-2);
  });

  it('differs from Math.round on negative halves', () => {
    expect(Math.round(-0.5)).toBe(-0);
    expect(roundHalfUp(-0.5)).toBe(-1);
  });
});

describe('taxOn', () => {
  it('computes 5% GST', () => {
    expect(taxOn(paise(84000), basisPoints(500))).toBe(4200);
  });

  it('computes 18% GST', () => {
    expect(taxOn(paise(84000), basisPoints(1800))).toBe(15120);
  });

  it('rounds to whole paise', () => {
    // 12345 × 5% = 617.25 paise → 617
    expect(taxOn(paise(12345), basisPoints(500))).toBe(617);
  });

  it('is zero for an unregistered outlet', () => {
    expect(taxOn(paise(84000), basisPoints(0))).toBe(0);
  });
});

describe('splitCgstSgst', () => {
  it('halves split exactly, never drifting from the total', () => {
    const { cgst, sgst } = splitCgstSgst(paise(4200));
    expect(cgst).toBe(2100);
    expect(sgst).toBe(2100);
    expect(cgst + sgst).toBe(4200);
  });

  it('an odd total still sums exactly — §15.4 rule 4', () => {
    const { cgst, sgst } = splitCgstSgst(paise(617));
    expect(cgst).toBe(309);
    expect(sgst).toBe(308);
    expect(cgst + sgst).toBe(617);
  });

  it('sums exactly for every total in a wide range', () => {
    for (let t = 0; t < 5000; t++) {
      const { cgst, sgst } = splitCgstSgst(paise(t));
      expect(cgst + sgst).toBe(t);
    }
  });
});

describe('roundToRupee', () => {
  it('rounds up and records a negative round-off', () => {
    const { total, roundOff } = roundToRupee(paise(88240));
    expect(total).toBe(88200);
    expect(roundOff).toBe(-40);
  });

  it('rounds down and records a positive round-off', () => {
    const { total, roundOff } = roundToRupee(paise(88260));
    expect(total).toBe(88300);
    expect(roundOff).toBe(40);
  });

  it('leaves a whole rupee untouched', () => {
    const { total, roundOff } = roundToRupee(paise(88200));
    expect(total).toBe(88200);
    expect(roundOff).toBe(0);
  });

  it('total minus round-off always reconstructs the original', () => {
    for (let amount = 0; amount < 3000; amount++) {
      const { total, roundOff } = roundToRupee(paise(amount));
      expect(total - roundOff).toBe(amount);
      expect(total % 100).toBe(0);
    }
  });
});

describe('apportion', () => {
  it('splits ₹1,240 three ways with the remainder to the first — §14.4', () => {
    const parts = apportion(paise(124000), 3);
    expect(parts).toEqual([41334, 41333, 41333]);
    expect(addPaise(...parts)).toBe(124000);
  });

  it('sums exactly to the original for every split up to 12 ways', () => {
    for (let amount = 0; amount < 500; amount++) {
      for (let n = 1; n <= 12; n++) {
        const parts = apportion(paise(amount), n);
        expect(parts).toHaveLength(n);
        expect(addPaise(...parts)).toBe(amount);
      }
    }
  });

  it('shares differ by at most one paisa', () => {
    const parts = apportion(paise(100001), 7);
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
  });

  it('rejects a non-positive number of parts', () => {
    expect(() => apportion(paise(100), 0)).toThrow(RangeError);
  });
});

describe('multiplyPaise', () => {
  it('multiplies a unit price by quantity', () => {
    expect(multiplyPaise(paise(18000), 3)).toBe(54000);
  });

  it('rejects a negative quantity — §25 T2.2', () => {
    expect(() => multiplyPaise(paise(18000), -5)).toThrow(RangeError);
  });

  it('rejects a fractional quantity', () => {
    expect(() => multiplyPaise(paise(18000), 1.5)).toThrow(RangeError);
  });
});

describe('formatINR', () => {
  it.each([
    [45050, '₹450.50'],
    [100, '₹1.00'],
    [5, '₹0.05'],
    [0, '₹0.00'],
    [-45050, '-₹450.50'],
  ])('formats %s as %s', (input, expected) => {
    expect(formatINR(paise(input))).toBe(expected);
  });

  it('groups in the Indian numbering system', () => {
    expect(formatINR(paise(1234567890))).toBe('₹1,23,45,678.90');
  });
});

describe('a whole bill, end to end', () => {
  it('reconciles a 3-line bill at 5% GST — §15.1 pipeline', () => {
    // Paneer Tikka (Full) ×2 @ ₹320, Butter Naan ×4 @ ₹60, Lassi ×2 @ ₹90
    const lines = [
      multiplyPaise(rupeesToPaise(320), 2),
      multiplyPaise(rupeesToPaise(60), 4),
      multiplyPaise(rupeesToPaise(90), 2),
    ];
    const subtotal = addPaise(...lines);
    expect(subtotal).toBe(106000); // ₹1,060.00

    const tax = taxOn(subtotal, basisPoints(500));
    expect(tax).toBe(5300); // ₹53.00

    const { cgst, sgst } = splitCgstSgst(tax);
    expect(cgst + sgst).toBe(tax);

    const { total, roundOff } = roundToRupee(addPaise(subtotal, tax));
    expect(total).toBe(111300); // ₹1,113.00
    expect(roundOff).toBe(0);
    expect(subtotal + cgst + sgst + roundOff).toBe(total);
  });

  it('no per-line rounding drift across 30 lines — §25 M-14', () => {
    // 30 lines that each individually round badly at 5%.
    const lines = Array.from({ length: 30 }, () => paise(12345));
    const subtotal = addPaise(...lines);

    // Correct: tax on the summed base, once.
    const grouped = taxOn(subtotal, basisPoints(500));

    // Wrong: tax per line, then summed.
    const perLine = addPaise(...lines.map((l) => taxOn(l, basisPoints(500))));

    expect(grouped).toBe(18518); // 370350 × 5% = 18517.5 → 18518
    expect(perLine).toBe(18510); // 30 × 617
    expect(grouped).not.toBe(perLine); // the drift this rule exists to prevent
  });
});
