/**
 * Room codes travel in the WS URL query and invite links (?room=CODE).
 * One shared pattern so client pre-validation and the gateway agree; an
 * invalid code is rejected, never silently remapped to the public room.
 */
export const ROOM_CODE_RE = /^[A-Za-z0-9_-]{1,16}$/;

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_RE.test(code);
}
