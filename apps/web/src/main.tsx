import { appRoutes } from "@nyarsborsen/shared";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  currentPartyParam,
  HostLobby,
  PlayerLobby,
  setScopedParty,
  URL_CHANGE_EVENT,
} from "./lobby.js";
import { TvDashboard } from "./tv.js";
import "./style.css";

const routeNames = {
  "/tv": "Börstavla",
  "/play": "Spelare",
  "/host": "Värd",
} satisfies Record<(typeof appRoutes)[number], string>;
const path = window.location.pathname.replace(/\/$/, "");
const route = appRoutes.find((candidate) => candidate === path);
const root = document.getElementById("root");

function routeHref(target: string, party: string): string {
  if (!party) return target;
  const url = new URL(target, window.location.origin);
  url.searchParams.set("party", party);
  return `${url.pathname}${url.search}`;
}

function ViewNav({ route: current }: Readonly<{ route: string }>) {
  // The party parameter is read from the live URL and refreshed when the
  // URL is rewritten without a reload, so links never point at a party the
  // session has moved past.
  const [party, setParty] = useState(currentPartyParam);
  useEffect(() => {
    const update = (event: Event) => {
      if (event.type === "popstate") {
        // History navigation makes the address authoritative again.
        setScopedParty(null);
      }
      // A URL-change event carries the session's party, so the navigation
      // follows the session even when the address could not be updated.
      const detail = (event as CustomEvent<{ party?: string }>).detail;
      setParty(detail?.party?.trim() || currentPartyParam());
    };
    window.addEventListener("popstate", update);
    window.addEventListener(URL_CHANGE_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(URL_CHANGE_EVENT, update);
    };
  }, []);
  return (
    <nav aria-label="Vyer">
      {appRoutes.map((item) => (
        <a
          key={item}
          href={routeHref(item, party)}
          aria-current={current === item ? "page" : undefined}
        >
          {routeNames[item]}
        </a>
      ))}
    </nav>
  );
}

if (root) {
  createRoot(root).render(
    route === "/tv" ? (
      <TvDashboard />
    ) : (
      <main>
        <a className="brand" href="/">
          Nyårsbörsen
        </a>
        <h1>{route ? routeNames[route] : "Välj vy"}</h1>
        <ViewNav route={route ?? ""} />
        {route === "/host" && <HostLobby />}
        {route === "/play" && <PlayerLobby />}
      </main>
    ),
  );
}
