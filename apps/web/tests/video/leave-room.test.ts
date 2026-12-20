import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, it, expect, vi } from "vitest";

import { disconnectAndRelease, type LeavableRoom } from "@/lib/video/leave-room";

// Regression guard for AGENDAPROFE-2S: "NotAllowedError", unhandled, no stack,
// on /dashboard — minutes after every class a teacher taught from her iPhone.
// Leaving the call stopped the camera track but left it attached to the
// self-view, so livekit-client's visibility listener survived the call and
// asked for the camera again each time the phone was unlocked. iOS refused
// (the error); a browser that allows it turned the camera back on outside the
// call. See lib/video/leave-room.ts.

function fakeRoom(opts: { disconnect?: () => Promise<unknown> } = {}) {
  const order: string[] = [];
  const track = (name: string) => ({ detach: vi.fn(() => order.push(`detach:${name}`)) });
  const camera = track("camera");
  const mic = track("mic");
  const room = {
    localParticipant: {
      trackPublications: new Map<string, { track?: { detach(): unknown } }>([
        ["TR_cam", { track: camera }],
        ["TR_mic", { track: mic }],
        // A publication whose track is already gone must not break the leave.
        ["TR_gone", { track: undefined }],
      ]),
    },
    disconnect: vi.fn(() => {
      order.push("disconnect");
      // livekit clears the local publications as it unpublishes: whatever is
      // detached afterwards has to come from a snapshot taken before.
      room.localParticipant.trackPublications.clear();
      return opts.disconnect ? opts.disconnect() : Promise.resolve();
    }),
  } satisfies LeavableRoom;
  return { room, camera, mic, order };
}

describe("disconnectAndRelease", () => {
  it("detaches every local track before disconnecting", async () => {
    const { room, order } = fakeRoom();

    await disconnectAndRelease(room);

    expect(order.slice(0, 3)).toEqual(["detach:camera", "detach:mic", "disconnect"]);
  });

  it("detaches them again once the disconnect settles, from a snapshot taken before it", async () => {
    // The call screen re-attaches the self-view on a 2-second timer; one
    // detach before an async disconnect can be undone in between.
    const { room, camera, mic } = fakeRoom();

    await disconnectAndRelease(room);

    expect(camera.detach).toHaveBeenCalledTimes(2);
    expect(mic.detach).toHaveBeenCalledTimes(2);
  });

  it("still disconnects, and still releases, when the disconnect rejects", async () => {
    const { room, camera } = fakeRoom({ disconnect: () => Promise.reject(new Error("gone")) });

    await expect(disconnectAndRelease(room)).rejects.toThrow("gone");

    expect(room.disconnect).toHaveBeenCalledTimes(1);
    expect(camera.detach).toHaveBeenCalledTimes(2);
  });
});

describe("leaving a call goes through disconnectAndRelease", () => {
  // The class of bug, not the instance: any bare `disconnect()` on a LiveKit
  // room leaves its local tracks attached and the camera listener alive.
  const src = join(__dirname, "../../src");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });

  it("has no bare room.disconnect() outside lib/video/leave-room.ts", () => {
    const offenders = files(src)
      .filter((path) => !path.endsWith(join("lib", "video", "leave-room.ts")))
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .map((line, i) => ({ line, at: `${relative(src, path)}:${i + 1}` }))
          .filter(({ line }) => /\b(room|roomRef\.current\??)\.disconnect\(/.test(line))
          .map(({ at }) => at),
      );

    expect(offenders).toEqual([]);
  });
});
