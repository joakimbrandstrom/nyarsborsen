import { appRoutes } from "@nyarsborsen/shared";
import { createRoot } from "react-dom/client";
import { HostLobby, PlayerLobby } from "./lobby.js";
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
      </main>
    ),
  );
}
