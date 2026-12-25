import { appRoutes } from "@nyarsborsen/shared";
import { createRoot } from "react-dom/client";
import { HostLobby, PlayerLobby, TvLobby } from "./lobby.js";
import "./style.css";

const routeNames = {
  "/tv": "Börstavla",
  "/play": "Spelare",
  "/host": "Värd",
} satisfies Record<(typeof appRoutes)[number], string>;
const path = window.location.pathname.replace(/\/$/, "");
const route = appRoutes.find((candidate) => candidate === path);
const root = document.getElementById("root");

if (root) {
  createRoot(root).render(
    <main>
      <a className="brand" href="/">
        Nyårsbörsen
      </a>
      <h1>{route ? routeNames[route] : "Välj vy"}</h1>
      <nav aria-label="Vyer">
        {appRoutes.map((item) => (
          <a
            key={item}
            href={item}
            aria-current={route === item ? "page" : undefined}
          >
            {routeNames[item]}
          </a>
        ))}
      </nav>
      {route === "/host" && <HostLobby />}
      {route === "/play" && <PlayerLobby />}
      {route === "/tv" && <TvLobby />}
    </main>,
  );
}
