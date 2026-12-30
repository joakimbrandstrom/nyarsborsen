import type { PublicPartyMusic } from "@nyarsborsen/shared/lobby";
import { useEffect, useState } from "react";
import { musicPanelModel } from "./music-panel-data.js";

export function MusicPanel({
  partyId,
  music,
}: Readonly<{ partyId: string; music: PublicPartyMusic | null }>) {
  const model = musicPanelModel(partyId, music);
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    setFailedUrl(undefined);
  }, [music]);
  if (!model) return null;
  const qrFailed = failedUrl === model.invitationUrl;

  return (
    <section className="tv-music-panel" aria-labelledby="tv-music-heading">
      <div className="tv-music-copy">
        <p className="tv-music-eyebrow">Spotify Jam</p>
        <h2 id="tv-music-heading">{model.title}</h2>
        <p>
          Skanna QR-koden med mobilen för att öppna Spotify och delta i kvällens
          gemensamma musik.
        </p>
        <p className="tv-music-note">
          Musiken är separat från börsen och påverkar inte spelet.
        </p>
      </div>
      {qrFailed ? (
        <output className="tv-music-fallback">
          QR-koden kunde inte visas. Öppna Spotify Jam-länken från spelarvyn i
          stället.
        </output>
      ) : (
        <img
          className="tv-music-qr"
          src={model.qrSrc}
          alt={model.qrAlt}
          width={240}
          height={240}
          onError={() => setFailedUrl(model.invitationUrl)}
        />
      )}
    </section>
  );
}
