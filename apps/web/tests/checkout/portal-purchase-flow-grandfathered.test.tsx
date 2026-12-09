// @vitest-environment jsdom
//
// grandfathering, per package, on the signed-in repurchase screen.
//
// What this pins is that the DISPLAY agrees with the charge. The flat column
// this replaced was applied to every row of the list, so a student held at an
// old 4-class price saw the 20-class package at that price, labelled "your
// agreed price" — and `startCheckout` then charged it. Display and charge were
// wrong together, which is why nothing caught it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";

(globalThis as Record<string, unknown>).React = React;

const { formatMinorUnits: formatMinorUnitsForMock } = await vi.hoisted(
  async () => await import("@spiralclass/shared"),
);
vi.mock("@/components/locale-provider", () => ({
  // D-153: the real formatter, in English, as the tests expect.
  useFormatMoney: () => (minorUnits: number, currency?: string) =>
    formatMinorUnitsForMock(minorUnits, currency, "en"),
  useT: () => (key: string) => key,
  useLocale: () => "en",
}));

vi.mock("@/app/actions/checkout", () => ({
  createPortalCheckoutIntent: vi.fn(),
}));

vi.mock("@stripe/stripe-js", () => ({ loadStripe: vi.fn() }));
vi.mock("@stripe/react-stripe-js", () => ({
  EmbeddedCheckoutProvider: () => null,
  EmbeddedCheckout: () => null,
}));

const { PortalPurchaseFlow } = await import("@/app/(student)/my-classes/buy/portal-purchase-flow");

/** An agreed price; `card` is the agreed card price, null when none is set. */
const agreed = (price: number, card: number | null = null) => ({
  priceMinorUnits: price,
  cardPriceMinorUnits: card,
});

const WISE = {
  id: "wise-1",
  kind: "wise" as const,
  enabled: true,
  accountHolder: "Alicia Moreno",
  wiseHandle: "alicia",
  wiseEmail: null,
};

// Alicia Moreno's real ladder after the 2026-08-31 repricing.
const FOUR = {
  id: "tpl-4",
  name: "4 classes / 2 months",
  classCount: 4,
  classDurationMin: 50,
  priceMinorUnits: 185_000,
  transferPriceMinorUnits: null,
  twoPersonPriceMinorUnits: null,
  twoPersonTransferPriceMinorUnits: null,
  expirationMonths: 2,
};
const TWENTY = {
  id: "tpl-20",
  name: "20 classes / 7 months",
  classCount: 20,
  classDurationMin: 50,
  priceMinorUnits: 800_000,
  transferPriceMinorUnits: null,
  twoPersonPriceMinorUnits: null,
  twoPersonTransferPriceMinorUnits: null,
  expirationMonths: 7,
};

describe("PortalPurchaseFlow — per-package grandfathered prices", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(
    agreedPrices: Record<string, ReturnType<typeof agreed>>,
    rails: { stripeReady: boolean; instruments: (typeof WISE)[] } = {
      stripeReady: true,
      instruments: [],
    },
  ) {
    act(() => {
      root.render(
        React.createElement(PortalPurchaseFlow, {
          teacherId: "t1",
          templates: [FOUR, TWENTY],
          currency: "MXN",
          agreedPrices,
          ...rails,
        }),
      );
    });
  }

  const shown = () => container.textContent ?? "";

  it("shows catalog prices for a student with no agreed price", () => {
    render({});
    expect(shown()).toContain("1,850.00");
    expect(shown()).toContain("8,000.00");
    expect(shown()).not.toContain("web.studentBuy.yourAgreedPrice");
  });

  // The regression. Grandfathered on the 4-class package only.
  it("holds ONLY the agreed package at its old price, and marks just that one", () => {
    render({ [FOUR.id]: agreed(130_000) });
    // Her old 4-class price.
    expect(shown()).toContain("1,300.00");
    // The 20-class package stays at catalog — it was never agreed.
    expect(shown()).toContain("8,000.00");
    // ...and the agreed price appears once, not on every row.
    expect(shown().match(/1,300\.00/g)).toHaveLength(1);
    // Exactly one row carries the "your agreed price" label.
    expect(shown().match(/web\.studentBuy\.yourAgreedPrice/g)).toHaveLength(1);
  });

  it("marks every row when every package was agreed", () => {
    render({ [FOUR.id]: agreed(130_000), [TWENTY.id]: agreed(600_000) });
    expect(shown()).toContain("1,300.00");
    expect(shown()).toContain("6,000.00");
    expect(shown().match(/web\.studentBuy\.yourAgreedPrice/g)).toHaveLength(2);
  });

  // A teacher agreed 1,300 by Wise and 1,360 by card, so Stripe's fee does not
  // come out of what she agreed. The page must show the price of the rail the
  // student is on, the same rule checkout charges by (agreedPriceOnRail).
  it("shows the agreed card price on the card rail", () => {
    render({ [FOUR.id]: agreed(130_000, 136_000) });
    expect(shown()).toContain("1,360.00");
    expect(shown()).not.toContain("1,300.00");
  });

  it("shows the agreed price, and the saving, when the student pays over Wise", () => {
    render({ [FOUR.id]: agreed(130_000, 136_000) }, { stripeReady: false, instruments: [WISE] });
    expect(shown()).toContain("1,300.00");
    expect(shown()).toContain("web.studentBuy.youSave");
  });

  it("shows no saving when no card price was agreed", () => {
    render({ [FOUR.id]: agreed(130_000) }, { stripeReady: false, instruments: [WISE] });
    expect(shown()).toContain("1,300.00");
    expect(shown()).not.toContain("web.studentBuy.youSave");
  });

  // The hidden `templateId` is what the server prices against, so picking a
  // package the student has no agreed price for must submit THAT template —
  // the server then resolves its own price and finds no agreed one.
  it("submits the selected package's template id", () => {
    render({ [FOUR.id]: agreed(130_000) });
    const submitted = () =>
      container.querySelector<HTMLInputElement>('input[name="templateId"]')?.value;
    expect(submitted()).toBe(FOUR.id);

    const twenty = container.querySelector<HTMLInputElement>(
      `input[type="radio"][value="${TWENTY.id}"]`,
    );
    expect(twenty).not.toBeNull();
    act(() => {
      twenty!.click();
    });
    expect(submitted()).toBe(TWENTY.id);
  });
});
