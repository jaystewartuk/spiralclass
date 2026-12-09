import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import type { Teacher } from "@prisma/client";
import { createT } from "@spiralclass/shared";

// Classic-runtime JSX under vitest's esbuild (same shim as
// tests/students/overview-all-classes-link.test.ts).
(globalThis as Record<string, unknown>).React = React;

// A teacher typed Quick notes during her calls ("Nos quedamos en la pag.130")
// and could not find them afterwards: the learning profile counts them but
// never shows her words. The student's Overview lists them, each opening the
// class it was written in.

const STUDENT = "5f0c2a1e-7b3d-4c8e-9a6f-1d2e3f4a5b6c";
const NOW = new Date("2026-12-08T15:00:00Z");

const insights = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    booking: { findMany: async () => [] },
    studentNote: { findMany: async () => [] },
    studentLearningProfile: { findUnique: async () => null },
    lessonInsight: { findMany: async () => insights.rows },
  },
}));
vi.mock("@/app/(app)/dashboard/students/[studentId]/student-notes-form", () => ({
  StudentNotes: () => null,
}));

const { OverviewTab } = await import("@/app/(app)/dashboard/students/[studentId]/tab-overview");

async function render() {
  const el = await OverviewTab({
    studentId: STUDENT,
    studentName: "Louella",
    teacher: { id: "t1", timezone: "America/Mexico_City" } as Teacher,
    locale: "es",
    t: createT("es"),
    now: NOW,
    limit: 5,
    studentTimezone: "America/Mexico_City",
    goals: null,
    interests: null,
    levelLabel: null,
    liveBookingId: null,
  });
  return renderToStaticMarkup(el);
}

describe("the student Overview's notes from your classes", () => {
  it("shows each quick note's words, dated in her zone, linked to its class", async () => {
    insights.rows = [
      {
        id: "i1",
        bookingId: "b-133",
        summary: "Terminamos la página 133",
        booking: { scheduledStart: new Date("2026-11-30T18:00:00Z") },
      },
    ];
    const out = await render();

    expect(out).toContain("Notas de tus clases");
    const link = out.match(/<a[^>]*href="\/dashboard\/classes\/b-133"[^>]*>(.*?)<\/a>/);
    expect(link?.[1]).toContain("Terminamos la página 133");
    expect(link?.[1]).toContain("30 de noviembre de 2026");
  });

  it("says how to write one when there are none yet", async () => {
    insights.rows = [];
    const out = await render();
    expect(out).toContain("Todavía ninguna. En una llamada, Nota rápida guarda una línea aquí.");
  });
});
