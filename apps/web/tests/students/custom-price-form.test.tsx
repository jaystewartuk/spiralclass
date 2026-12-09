// @vitest-environment jsdom
//
// The teacher's agreed-price form, per package. A teacher agreed 1,300 MXN
// with a student paying over Wise; the student then paid by card, Stripe took
// its fee from the 1,300, and she received less than she had agreed. A teacher
// who takes card payments can now agree a card price beside it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";

(globalThis as Record<string, unknown>).React = React;

vi.mock("@/components/locale-provider", () => ({
  useFormatMoney: () => (minorUnits: number) => String(minorUnits / 100),
  useT: () => (key: string) => key,
  useLocale: () => "es",
}));
vi.mock("@/components/pricing-currency-context", () => ({
  usePricingCurrency: () => "MXN",
}));
vi.mock("@/app/actions/overrides", () => ({ setStudentCustomPrice: vi.fn() }));

const { CustomPriceForm } =
  await import("@/app/(app)/dashboard/students/[studentId]/custom-price-form");

const TPL = { id: "tpl-4", name: "4 clases", priceMinorUnits: 185_000 };

describe("CustomPriceForm — the agreed card price", () => {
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

  function render(cardRail: boolean, cardPriceMinorUnits: number | null = 136_000) {
    act(() => {
      root.render(
        React.createElement(CustomPriceForm, {
          studentId: "s1",
          templates: [TPL],
          current: { [TPL.id]: { priceMinorUnits: 130_000, cardPriceMinorUnits } },
          cardRail,
        }),
      );
    });
  }
  const sent = () =>
    JSON.parse(
      container.querySelector<HTMLInputElement>('input[name="pricesJson"]')!.value,
    ) as Record<string, unknown>[];

  it("asks a teacher who takes cards for a card price, prefilled, and sends it", () => {
    render(true);
    const card = container.querySelector<HTMLInputElement>(`#card-price-${TPL.id}`);
    expect(card?.value).toBe("1360");
    expect(sent()).toEqual([{ templateId: TPL.id, minorUnits: 130_000, cardMinorUnits: 136_000 }]);
  });

  it("sends an empty card price as a clear, so the agreed price applies by card", () => {
    render(true, null);
    expect(sent()).toEqual([{ templateId: TPL.id, minorUnits: 130_000, cardMinorUnits: null }]);
  });

  it("says Stripe takes the fee and links Stripe's own prices", () => {
    render(true);
    expect(container.textContent).toContain("web.dashboard.students.price.cardPriceHint");
    const link = container.querySelector<HTMLAnchorElement>('a[href*="stripe.com"]');
    expect(link?.textContent).toBe("web.pricing.fees.stripeLink");
  });

  // Without the card rail the field is not shown, and not sent — so a card
  // price stored earlier is left exactly as it is.
  it("neither shows nor sends a card price without the card rail", () => {
    render(false);
    expect(container.querySelector(`#card-price-${TPL.id}`)).toBeNull();
    expect(sent()).toEqual([{ templateId: TPL.id, minorUnits: 130_000 }]);
  });
});
