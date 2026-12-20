// Leaving a call has to let go of the camera, not just stop it.
//
// livekit-client (2.24.1) gives every video track it attaches to an element a
// `visibilitychange` listener on `document`, and removes it only when the last
// element is detached (`Track.attach` / `Track.detach`). On a phone, that
// listener restarts a LOCAL track the moment the page comes back into view if
// the track "needs reacquisition" — and a stopped track does, because its
// readyState is no longer "live". The restart is `getUserMedia`, fired from the
// listener with nothing awaiting or catching it.
//
// `room.disconnect()` unpublishes and stops the local tracks but never detaches
// them, and the call screen's self-view (and picture-in-picture mirror) keep
// their elements attached. Leaving is a client-side navigation, so the document
// — and the listener, and the stopped track it holds — outlive the call. Every
// time the phone was locked and unlocked afterwards, the library asked for the
// camera again from whatever page the teacher had moved on to:
//
// - iOS refuses without a tap: AGENDAPROFE-2S, "NotAllowedError", unhandled, on
//   /dashboard, after every class a teacher taught from her iPhone.
// - A browser that allows it turns the camera back on, outside the call, with
//   nothing on screen to say so. Reproduced in Chrome with a mobile user agent.
//
// Detaching is the library's own "nobody is showing this track" signal, so it
// is what removes the listener. It is done twice: before the disconnect, while
// the publications still name the tracks; and after it settles, because the
// call screen re-attaches the self-view on a timer and could do so in between.

type DetachableTrack = { detach(): unknown };

// Structural, not `Room`: the same reason audio-playback.ts and
// call-connection.ts never mention Room — it is testable without a browser,
// a media server or a WebRTC stack.
export type LeavableRoom = {
  localParticipant: {
    trackPublications: ReadonlyMap<string, { track?: DetachableTrack | undefined }>;
  };
  disconnect(): Promise<unknown>;
};

/**
 * Disconnect from the room AND release every local track from the elements
 * showing it, so no livekit visibility listener survives the call to reacquire
 * the camera or microphone later. Use this instead of `room.disconnect()`.
 */
export function disconnectAndRelease(room: LeavableRoom): Promise<void> {
  const tracks = [...room.localParticipant.trackPublications.values()].flatMap((publication) =>
    publication.track ? [publication.track] : [],
  );
  const release = () => tracks.forEach((track) => track.detach());
  release();
  return room.disconnect().then(release, (err: unknown) => {
    release();
    throw err;
  });
}
