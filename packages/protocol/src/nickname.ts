/** 기획서 06장. 앞뒤 공백 제거, NFC 정규화, 표시 문자 2~10개, 제어 문자 금지. */
export function normalizeNickname(raw: string): string | null {
  const name = raw.normalize('NFC').trim()
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\ufeff]/.test(name)) return null
  const length = Array.from(name).length
  if (length < 2 || length > 10) return null
  return name
}

/** 혼동하기 쉬운 0·O·1·I를 뺀 초대 코드 문자. */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const ROOM_CODE_LENGTH = 6

export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase()
}
