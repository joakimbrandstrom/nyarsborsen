import type { PublicPartyMusic } from "@nyarsborsen/shared/lobby";

export const MUSIC_JOIN_LABEL = "Gå med i Spotify Jam";
export const MUSIC_QR_ALT = "QR-kod för att gå med i Spotify Jam";

export interface MusicPanelModel {
  title: string;
  qrSrc: string;
  qrAlt: string;
  invitationUrl: string;
}

export function musicPanelModel(
  partyId: string,
  music: PublicPartyMusic | null | undefined,
): MusicPanelModel | null {
  if (!music?.invitationUrl?.trim()) return null;
  return {
    title: MUSIC_JOIN_LABEL,
    qrSrc: `/api/parties/${encodeURIComponent(partyId)}/music-qr?u=${encodeURIComponent(music.invitationUrl)}`,
    qrAlt: MUSIC_QR_ALT,
    invitationUrl: music.invitationUrl,
  };
}
