// A price a teacher agreed with one student for one package
// (`teacher_student_template_prices`, docs/features/payments.md, "Pricing at
// checkout"). Checkout, the student's buy page and the teacher's form all read
// it through this rule, so the page and the charge cannot disagree.
//
// TWO NUMBERS, because a payment made through Stripe arrives lower than the
// price: Stripe takes its processing fee from it, on the teacher's own account
// (D-143). A teacher who agreed a rate paid over Wise, where Stripe takes
// nothing, saw that same rate charged by card, and Stripe's fee came out of
// what she had agreed. So:
//
// - `priceMinorUnits` is the agreed price. It is what the student pays on every
//   rail unless a card price is set.
// - `cardPriceMinorUnits` replaces it when the student pays through Stripe.
//   Null means "the same price by card", which is how every agreed price before
//   this column behaved, so no existing student's price changed.
//
// Neither ever prices a package for two (D-149): see `effectivePriceMinorUnits`.

export type AgreedPrice = {
  priceMinorUnits: number;
  cardPriceMinorUnits: number | null;
};

/** The rails a student can pay on. Stripe, or a manual transfer (Wise, D-145). */
export type AgreedPriceRail = "stripe" | "manual_transfer";

/** What this agreed price charges on this rail. */
export function agreedPriceOnRail(agreed: AgreedPrice, rail: AgreedPriceRail): number {
  return rail === "stripe"
    ? (agreed.cardPriceMinorUnits ?? agreed.priceMinorUnits)
    : agreed.priceMinorUnits;
}
