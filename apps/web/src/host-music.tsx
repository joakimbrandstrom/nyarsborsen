import type { HostSnapshot } from "@nyarsborsen/shared/live";
import { useState, type FormEvent } from "react";
import { formString } from "./form-value.js";
import { useCommand } from "./use-command.js";

type HostRequest = <Result>(path: string, payload: unknown) => Promise<Result>;

export function HostMusic({
  snapshot,
  enabled,
  request,
  refresh,
}: Readonly<{
  snapshot: HostSnapshot;
  enabled: boolean;
  request: HostRequest;
  refresh: () => void;
}>) {
  const { music } = snapshot;
  const { busy, feedback, runAction } = useCommand();
  const [confirmRemove, setConfirmRemove] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const url = formString(new FormData(event.currentTarget), "invitationUrl");
    void runAction(async () => {
      await request("music", { invitationUrl: url, enabled: true });
      refresh();
    }, "Spotify Jam-länken sparades och panelen visas.");
  }

  function toggle(show: boolean) {
    void runAction(
      async () => {
        await request("music", { enabled: show });
        refresh();
      },
      show ? "Spotify Jam-panelen visas." : "Spotify Jam-panelen döljs.",
    );
  }

  function remove() {
    void runAction(async () => {
      await request("music", { invitationUrl: null, enabled: false });
      setConfirmRemove(false);
      refresh();
    }, "Spotify Jam-länken togs bort.");
  }

  return (
    <section className="lobby-panel host-control-panel host-music-panel">
      <h2>Spotify Jam</h2>
      <p>
        Valfri Spotify Jam-länk som visas i spelarvyn, inte på TV-tavlan. Lägg
        bara in länken som Spotifys inbyggda Jam-funktion skapar. Nyårsbörsen
        ansluter inte till Spotify och musiken påverkar inte börsen.
      </p>
      {music.invitationUrl ? (
        <p className="host-music-status">
          {music.enabled ? "Panelen visas." : "Panelen är dold."}{" "}
          <span className="host-music-url">{music.invitationUrl}</span>
        </p>
      ) : (
        <p>Ingen Jam-länk är konfigurerad.</p>
      )}
      <form className="lobby-form" onSubmit={submit}>
        <label>
          {music.invitationUrl ? "Ersätt Spotify Jam-länk" : "Spotify Jam-länk"}
          <input
            name="invitationUrl"
            type="url"
            inputMode="url"
            autoComplete="off"
            required
            maxLength={2048}
            placeholder="https://open.spotify.com/..."
          />
        </label>
        <button type="submit" disabled={!enabled || busy}>
          {music.invitationUrl ? "Byt länk och visa" : "Spara och visa"}
        </button>
      </form>
      <div className="lobby-actions">
        {music.invitationUrl &&
          (music.enabled ? (
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() => toggle(false)}
            >
              Dölj panelen
            </button>
          ) : (
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() => toggle(true)}
            >
              Visa panelen
            </button>
          ))}
        {music.invitationUrl &&
          (confirmRemove ? (
            <>
              <button
                type="button"
                disabled={!enabled || busy}
                onClick={remove}
              >
                Bekräfta borttagning
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRemove(false)}
              >
                Avbryt
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!enabled || busy}
              onClick={() => setConfirmRemove(true)}
            >
              Ta bort länken
            </button>
          ))}
      </div>
      {feedback && (
        <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>
      )}
    </section>
  );
}
