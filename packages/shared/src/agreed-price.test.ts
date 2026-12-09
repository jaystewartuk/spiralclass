import { describe, expect, it } from "vitest";

import { agreedPriceOnRail } from "./agreed-price";

// A teacher agreed 1,300 MXN with a student who paid over Wise. The student
// then paid by card, Stripe took its fee from the 1,300, and the teacher got
// less than she had agreed. A card price of its own fixes that; with none set,
// the agreed price is charged on both rails exactly as before.

describe("agreedPriceOnRail", () => {
  it("charges the agreed price on both rails when no card price is set", () => {
    const agreed = { priceMinorUnits: 130_000, cardPriceMinorUnits: null };
    expect(agreedPriceOnRail(agreed, "stripe")).toBe(130_000);
    expect(agreedPriceOnRail(agreed, "manual_transfer")).toBe(130_000);
  });

  it("charges the card price through Stripe and the agreed price by transfer", () => {
    const agreed = { priceMinorUnits: 130_000, cardPriceMinorUnits: 136_000 };
    expect(agreedPriceOnRail(agreed, "stripe")).toBe(136_000);
    expect(agreedPriceOnRail(agreed, "manual_transfer")).toBe(130_000);
  });

  it("honours a card price of zero rather than falling back", () => {
    expect(agreedPriceOnRail({ priceMinorUnits: 100, cardPriceMinorUnits: 0 }, "stripe")).toBe(0);
  });
});
