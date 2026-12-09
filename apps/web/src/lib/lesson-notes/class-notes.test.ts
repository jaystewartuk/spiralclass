import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

import { CLASS_NOTES_SHOWN, classNotesFor } from "./class-notes";

// A teacher's in-call quick notes were saved and then unreadable: the learning
// profile shows patterns, not her words, and the class page buries them among
// the AI's findings for one class. These pin the query the student page lists
// them from.

type Row = {
  id: string;
  bookingId: string;
  teacherId: string;
  source: string;
  summary: string;
  dismissedAt: Date | null;
  createdAt: Date;
  booking: { teacherId: string; studentId: string; scheduledStart: Date };
};

function row(over: Partial<Row> & Pick<Row, "id">): Row {
  return {
    bookingId: `b-${over.id}`,
    teacherId: "t1",
    source: "teacher",
    summary: `note ${over.id}`,
    dismissedAt: null,
    createdAt: new Date("2026-12-01T10:00:00Z"),
    booking: {
      teacherId: "t1",
      studentId: "s1",
      scheduledStart: new Date("2026-12-01T10:00:00Z"),
    },
    ...over,
  };
}

type Where = {
  teacherId: string;
  source: string;
  dismissedAt: null;
  booking: { teacherId: string; studentId: string };
};

// Honours the where clause and the two-level ordering the way Prisma does.
function makeDb(rows: Row[]) {
  const findMany = vi.fn(async (args: { where: Where; take: number }) => {
    const w = args.where;
    return rows
      .filter(
        (r) =>
          r.teacherId === w.teacherId &&
          r.source === w.source &&
          r.dismissedAt === null &&
          r.booking.teacherId === w.booking.teacherId &&
          r.booking.studentId === w.booking.studentId,
      )
      .sort(
        (a, b) =>
          b.booking.scheduledStart.getTime() - a.booking.scheduledStart.getTime() ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      )
      .slice(0, args.take);
  });
  return {
    db: { lessonInsight: { findMany } } as unknown as Pick<PrismaClient, "lessonInsight">,
    findMany,
  };
}

describe("classNotesFor", () => {
  it("lists her notes for this student, newest class first, with the class they belong to", async () => {
    const { db } = makeDb([
      row({
        id: "old",
        summary: "Nos quedamos en la pag.130",
        booking: {
          teacherId: "t1",
          studentId: "s1",
          scheduledStart: new Date("2026-11-23T18:00:00Z"),
        },
      }),
      row({
        id: "new",
        summary: "Terminamos la página 133",
        booking: {
          teacherId: "t1",
          studentId: "s1",
          scheduledStart: new Date("2026-11-30T18:00:00Z"),
        },
      }),
    ]);

    const notes = await classNotesFor(db, "t1", "s1");

    expect(notes).toEqual([
      {
        id: "new",
        bookingId: "b-new",
        summary: "Terminamos la página 133",
        classStart: new Date("2026-11-30T18:00:00Z"),
      },
      {
        id: "old",
        bookingId: "b-old",
        summary: "Nos quedamos en la pag.130",
        classStart: new Date("2026-11-23T18:00:00Z"),
      },
    ]);
  });

  it("orders two notes from one class by when she wrote them, latest first", async () => {
    const { db } = makeDb([
      row({ id: "first", createdAt: new Date("2026-12-03T22:05:00Z") }),
      row({ id: "second", createdAt: new Date("2026-12-03T22:07:00Z") }),
    ]);
    expect((await classNotesFor(db, "t1", "s1")).map((n) => n.id)).toEqual(["second", "first"]);
  });

  it("leaves out the AI's findings, dismissed notes, other students and other teachers", async () => {
    const { db } = makeDb([
      row({ id: "mine" }),
      row({ id: "ai", source: "ai" }),
      row({ id: "dismissed", dismissedAt: new Date() }),
      row({
        id: "other-student",
        booking: { teacherId: "t1", studentId: "s2", scheduledStart: new Date() },
      }),
      row({
        id: "other-teacher",
        teacherId: "t2",
        booking: { teacherId: "t2", studentId: "s1", scheduledStart: new Date() },
      }),
    ]);
    expect((await classNotesFor(db, "t1", "s1")).map((n) => n.id)).toEqual(["mine"]);
  });

  it("scopes the note and its class to the teacher, and caps the list", async () => {
    const { db, findMany } = makeDb([]);
    await classNotesFor(db, "t1", "s1");
    const args = findMany.mock.calls[0]![0];
    expect(args.where).toEqual({
      teacherId: "t1",
      source: "teacher",
      dismissedAt: null,
      booking: { teacherId: "t1", studentId: "s1" },
    });
    expect(args.take).toBe(CLASS_NOTES_SHOWN);
  });
});
