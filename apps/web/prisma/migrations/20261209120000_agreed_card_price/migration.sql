-- An agreed per-student price of its own for card payments
-- (packages/shared/src/agreed-price.ts). Purely additive and nullable: NULL
-- charges the agreed price on every rail, which is what the code already
-- serving does (D-178).

ALTER TABLE "teacher_student_template_prices" ADD COLUMN "card_price_minor_units" INTEGER;
