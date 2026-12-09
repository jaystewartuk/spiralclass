import type { PrismaClient } from "@prisma/client";

// The teacher's own in-call notes for one student, newest first, each tied to
// the class it was written in.
//
// A quick note in the call is stored as a focus area of her own
// (`LessonInsight` with source "teacher"), which feeds the learning profile.
// But the profile shows patterns, never her words, and the class page shows
// the note among the AI's findings for that one class. A teacher writing "we
// stopped on page 130" could therefore not find it again before the next
// class: the note was kept and nowhere to be read. This list is where she
// reads it (docs/features/classes-lesson-content.md, "Your class notes").

// The most notes the student page lists. A year of weekly classes with a note
// or two each fits; the class page still holds every one.
export const CLASS_NOTES_SHOWN = 100;

export type ClassNote = {
  id: string;
  bookingId: string;
  summary: string;
  classStart: Date;
};

/**
 * Her notes for this student, dismissed ones left out. Scoped twice: the note
 * is hers (`teacherId`) and its class is hers with this student — a note on a
 * class with someone else never appears on this student's page.
 */
export async function classNotesFor(
  db: Pick<PrismaClient, "lessonInsight">,
  teacherId: string,
  studentId: string,
): Promise<ClassNote[]> {
  const rows = await db.lessonInsight.findMany({
    where: {
      teacherId,
      source: "teacher",
      dismissedAt: null,
      booking: { teacherId, studentId },
    },
    orderBy: [{ booking: { scheduledStart: "desc" } }, { createdAt: "desc" }],
    take: CLASS_NOTES_SHOWN,
    select: {
      id: true,
      bookingId: true,
      summary: true,
      booking: { select: { scheduledStart: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    bookingId: r.bookingId,
    summary: r.summary,
    classStart: r.booking.scheduledStart,
  }));
}
