// Groundhopping map: draws every ground from GROUNDS (data/grounds.js) on a Leaflet map,
// lists the games in the sidebar, and lets you filter the map to a single club.

const PHONE_WIDTH = 760;

// ---------- Helpers ----------

const parseDate = (iso) => new Date(`${iso}T12:00`);
const shortDate = (iso) => parseDate(iso).toLocaleDateString("en-IE", { day: "numeric", month: "short" });
const monthLabel = (iso) => parseDate(iso).toLocaleDateString("en-IE", { month: "long", year: "numeric" });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "Home vs Away", or "Home 2–2 Away" when the score is known, with "(abandoned)" after a game
// that never finished.
const matchLabel = (game) =>
  (game.score ? game.title.replace(" vs ", ` ${game.score} `) : game.title) + (game.abandoned ? " (abandoned)" : "");

// "Palmerstown Community School · LSL Senior 1A Sunday", or just the ground if the competition isn't known.
const venueLine = (game) => [game.groundName, game.competition].filter(Boolean).join(" · ");

// "St Patrick's CY" -> "SP", "Glenville FC" -> "G"
const initials = (name) =>
  name
    .replace(/\b(FC|AFC|CY)\b/g, "")
    .split(/\s+/)
    .filter((word) => /^[A-Z]/.test(word))
    .map((word) => word[0])
    .join("")
    .slice(0, 3);

// The home side of a game, as a club name that matches CRESTS and the Clubs tab.
// A title is "Home vs Away", so the home name is the first half - but it's the name I'd say out
// loud ("Stella Maris"), not always the full club name in `clubs` ("Stella Maris FC"), so the
// suffix is ignored when matching. Anything that isn't one of the two clubs that played gives
// null: charity matches with no "vs", selection sides, and short names like "St Pats".
const homeClub = (game) => {
  const [home] = game.title.split(" vs ");
  const tidy = (name) => name.replace(/\b(FC|AFC|CY)\b/g, "").trim().toLowerCase();
  const clubs = game.clubs ?? [];
  return clubs.find((club) => club === home) ?? clubs.find((club) => tidy(club) === tidy(home)) ?? null;
};

// A club's result in a game it played, from its side of the score ("2–1" is home first): "W", "D",
// "L", or null when there's no score or the game was abandoned (its score is only where it
// stopped). If the home name in the title doesn't match ("St Pats"), the away name might, and the
// home side is then the other club.
const resultFor = (game, club) => {
  const goals = game.score?.match(/^(\d+)\D+(\d+)$/);
  if (game.abandoned || !goals || !game.clubs?.includes(club)) return null;
  let home = homeClub(game);
  if (!home) {
    const name = game.title.split(" vs ")[1];
    const away = game.clubs.find((other) => other === name);
    if (!away || game.clubs.length !== 2) return null;
    home = game.clubs.find((other) => other !== away);
  }
  const [mine, theirs] = club === home ? [+goals[1], +goals[2]] : [+goals[2], +goals[1]];
  return mine > theirs ? "W" : mine < theirs ? "L" : "D";
};

// "3W 1D 2L" for a club across some of its games, from the ones with a score; empty when none had one.
const recordHtml = (club, clubGames = gamesByClub[club], label = "") => {
  const results = clubGames.map((game) => resultFor(game, club)).filter(Boolean);
  if (!results.length) return "";
  const count = (r) => results.filter((result) => result === r).length;
  const what = label ? `${label}: won` : "Won";
  return `<span class="club-record" title="${what} ${count("W")}, drew ${count("D")}, lost ${count("L")}">` +
    (label ? `<span class="side">${label}</span> ` : "") +
    ["W", "D", "L"].map((r) => `<span class="${r.toLowerCase()}">${count(r)}${r}</span>`).join(" ") + "</span>";
};

// Which of a club's teams played: plenty of clubs run a Saturday side and a Sunday side, and they're
// different teams with different records. A league's name says its day ("LSL Senior 1A Sunday"),
// and going up or down a division doesn't change it. Cups and friendlies don't say, so a game can
// set "side" itself; otherwise it's null.
const SIDES = ["Saturday", "Sunday"];
const sideOf = (game) => game.side ?? SIDES.find((day) => game.competition?.includes(day)) ?? null;

// A club's record across some of its games (all of them by default): one line normally, or a line
// per side when more than one of its teams played in them, with any game that can't be put to a
// side (a cup game) on an "Other" line.
const clubRecordHtml = (club, clubGames = gamesByClub[club]) => {
  const sides = SIDES.filter((day) => clubGames.some((game) => sideOf(game) === day));
  if (sides.length < 2) return recordHtml(club);
  const lines = [
    ...sides.map((day) => recordHtml(club, clubGames.filter((game) => sideOf(game) === day), day.slice(0, 3))),
    recordHtml(club, clubGames.filter((game) => !sideOf(game)), "Other"),
  ].filter(Boolean);
  return `<span class="club-records">${lines.join("")}</span>`;
};

// A stable colour per club name, so placeholders don't change between visits.
const colourFor = (name) => {
  const hash = [...name].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return `hsl(${hash % 360} 45% 38%)`;
};

// Photos live in photos/ (1800px) with small copies in photos/thumbs/ (480px).
const photoUrl = (file) => `photos/${file}`;
const thumbUrl = (file) => `photos/thumbs/${file}`;

// A clickable thumbnail of a game's first photo, with a count when there are more.
const thumbHtml = (game) =>
  game.photos?.length
    ? `<span class="thumb" role="button" tabindex="0" data-game="${game.id}" aria-label="Photos of ${game.title}">` +
      `<img src="${thumbUrl(game.photos[0])}" alt="" loading="lazy">` +
      `${game.photos.length > 1 ? `<span>${game.photos.length}</span>` : ""}</span>`
    : "";

const scrollToMapOnPhones = () => {
  if (innerWidth <= PHONE_WIDTH) scrollTo({ top: 0, behavior: "smooth" });
};

// ---------- Data ----------

// Newest first. A game's date has no time of day, so when I've been to two games on the same
// day the optional "time" (my first photo of each) says which came later.
const newestFirst = (a, b) => b.date.localeCompare(a.date) || (b.time ?? "").localeCompare(a.time ?? "");

// Every game, newest first, remembering which ground it was at. The game objects are shared
// with GROUNDS, so a game's id works whether it came from a ground or from this list.
const games = GROUNDS
  .flatMap((ground, groundIndex) => ground.games.map((game) => Object.assign(game, { groundIndex, groundName: ground.name })))
  .sort(newestFirst);
games.forEach((game, id) => (game.id = id));

// Club name -> the games I saw them play (charity matches don't count).
const gamesByClub = {};
for (const game of games) {
  if (game.tags?.includes("Charity match")) continue;
  for (const club of game.clubs) (gamesByClub[club] ??= []).push(game);
}

const clubCount = new Set(games.flatMap((game) => game.clubs)).size;

// The pins each ground gets on the map, in the same order as GROUNDS: one per club I've watched
// host there, each with that club's crest and its home games. Plenty of these pitches are council
// or school grounds that several clubs play out of, so a shared ground gets a pin per club side by
// side rather than one club standing in for all of them. The club I've seen host most comes
// first, with the most recent game breaking a tie, and it also takes any game with no home club
// to match (a short name like "St Pats"). Working it out from the games means it follows them:
// see a new club host at a ground and it gets its own pin by itself.
// A ground can set "club" to give it one pin with that crest, or null for one plain numbered pin
// at a neutral venue, holding all its games either way.
const groundPins = GROUNDS.map((ground, groundIndex) => {
  if ("club" in ground) return [{ groundIndex, club: ground.club, games: ground.games }];

  const seen = new Map(); // club -> games watched hosting here, newest game first within each
  for (const game of [...ground.games].sort(newestFirst)) {
    const club = homeClub(game);
    if (club) seen.set(club, (seen.get(club) ?? 0) + 1);
  }
  // Map keeps insertion order, so an equal count leaves the most recently seen club in front.
  const hosts = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([club]) => club);
  if (!hosts.length) return [{ groundIndex, club: null, games: ground.games }];

  return hosts.map((club) => ({
    groundIndex,
    club,
    games: ground.games.filter((game) => (homeClub(game) ?? hosts[0]) === club),
  }));
});

// The clubs with a pin at each ground, for the Clubs tab's home grounds.
const groundClubs = groundPins.map((pins) => pins.map((pin) => pin.club).filter(Boolean));

// ---------- Map ----------

const map = L.map("map");
const darkMode = matchMedia("(prefers-color-scheme: dark)").matches;

// Esri tiles: OpenStreetMap and CARTO block pages opened straight from disk.
const TILES = darkMode
  ? "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
  : "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
L.tileLayer(TILES, { maxZoom: darkMode ? 16 : 19, attribution: "Tiles &copy; Esri" }).addTo(map);

// A ground's marker: the home club's crest on a white disc, with the number of games in a corner
// badge once I've been more than once. Grounds with no home club to show (neutral venues) keep a
// plain numbered pin, and so does a club with no crest file, falling back to its initials badge.
// Crests are busy at this size and read as colour rather than detail, which is the point - it's
// the variety that tells the grounds apart at a glance. The popup still names the ground.
// A shared ground's pins sit in a row centred on the ground, `shift` pixels apart; a pixel offset
// rather than a nudge to the coordinates, so they stay side by side at every zoom.
const PIN_SPACING = 44; // a 36px crest, plus room for the count badge poking out of its corner

const pinIcon = (count, club = null, highlighted = false, shift = 0) => {
  // A crest pin is one size: the badge marks a repeat ground, so it needs no size bump too, and
  // 38px keeps the pins from crowding each other across Dublin. A plain pin still grows instead.
  const size = club ? 36 : count > 1 ? 30 : 24;
  // A crest fills the pin, so the count moves to a corner badge; a plain pin still just says it.
  const badge = club && count > 1 ? `<span class="count">${count}</span>` : "";
  const inside = club
    ? CRESTS[club]
      ? `<img src="${CRESTS[club]}" alt="">`
      : `<span class="initials" style="--badge-colour:${colourFor(club)}">${initials(club)}</span>`
    : count;

  return L.divIcon({
    className: "",
    html:
      `<div class="pin${club ? " crest" : ""}${highlighted ? " highlighted" : ""}" ` +
      `style="width:${size}px;height:${size}px">${inside}${badge}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2 - shift, size / 2],
    popupAnchor: [shift, 0], // the popup's tip points at this pin, not the middle of the row
  });
};

// Where a pin sits in its ground's row: 0 for a ground with one pin.
const pinShift = (pin) => {
  const row = groundPins[pin.groundIndex];
  return (row.indexOf(pin) - (row.length - 1) / 2) * PIN_SPACING;
};

// Google Maps at the ground's own coordinates: a lot of these are council or school pitches
// that a name search wouldn't find. On a phone this opens the Maps app.
const mapsUrl = (ground) => `https://www.google.com/maps/search/?api=1&query=${ground.lat},${ground.lon}`;

// The popup names the ground and, once I've seen more than one game there, gives the pin's club's
// record at it: the home club normally, or the picked club while the map is filtered to one.
// At a shared ground it lists only that pin's games and says who else plays there.
// Each game is a compact row, thumbnail beside the details, so a ground I keep going back to
// doesn't need a popup taller than the map.
const popupHtml = (ground, gamesShown, club, sharedWith = []) => {
  const record = club && gamesShown.length > 1 ? clubRecordHtml(club, gamesShown) : "";
  return `<b>${ground.name}</b>${record ? `<div class="popup-record">${club} ${record}</div>` : ""}` +
    (sharedWith.length ? `<div class="popup-shared">Also home to ${sharedWith.join(" and ")}</div>` : "") +
    `<a class="maps-link" href="${mapsUrl(ground)}" target="_blank" rel="noopener">Open in Google Maps ↗</a><ul class="popup-games">${gamesShown
    .map(
      (game) =>
        `<li data-game="${game.id}">${thumbHtml(game) || `<span class="thumb empty"></span>`}<div>` +
        `<small>${shortDate(game.date)} ${game.date.slice(0, 4)}${game.competition ? ` · ${game.competition}` : ""}</small>` +
        `<div class="popup-match">${matchLabel(game)}</div>` +
        `<button type="button" class="share-game">Share this game</button></div></li>`
    )
    .join("")}</ul>`;
};

// A pin as it is with every ground showing: its club's crest, its games, its place in the row.
const pinIconFor = (pin) => pinIcon(pin.games.length, pin.club, false, pinShift(pin));
const pinPopupFor = (pin) =>
  popupHtml(
    GROUNDS[pin.groundIndex],
    pin.games,
    pin.club,
    groundClubs[pin.groundIndex].filter((club) => club !== pin.club)
  );

// One marker per pin, kept on the pin, plus a flat list of them all.
for (const pin of groundPins.flat()) {
  const ground = GROUNDS[pin.groundIndex];
  pin.marker = L.marker([ground.lat, ground.lon], { icon: pinIconFor(pin) }).bindPopup(pinPopupFor(pin)).addTo(map);
}
const markers = groundPins.flat().map((pin) => pin.marker);

// The marker on show for a game, or for a ground when there's no game: the pin of the club that
// hosted it at a shared ground, or the ground's one pin while the map is filtered to a club.
const markerFor = (groundIndex, game = null) => {
  const pins = groundPins[groundIndex];
  if (selectedClub || !game) return pins[0].marker;
  return (pins.find((pin) => pin.games.includes(game)) ?? pins[0]).marker;
};

// A ground with lots of games makes a popup taller than the map, most of all on phones where
// the map is only 55vh. Cap it to fit (leaving room for the tip and pan padding) so the list
// scrolls inside the popup instead of running off the bottom.
const fitPopupsToMap = () => {
  const maxHeight = Math.max(160, map.getSize().y - 90);
  markers.forEach((marker) => {
    const popup = marker.getPopup();
    popup.options.maxHeight = maxHeight;
    if (!popup.isOpen()) return;
    popup.update();
    highlightSelectedGame(); // updating rebuilds the content
  });
};
fitPopupsToMap();
map.on("resize", fitPopupsToMap);

// A popup's games are marked as it opens. Closing it (or opening another, which closes it
// first) lets go of the picked game, so the link stops pointing at something not on screen.
map.on("popupopen", highlightSelectedGame);
map.on("popupclose", () => {
  if (selectedGame) selectGame(null);
});

// Share the picked game's link. On a phone that's the share sheet, which matters most added to
// the home screen, where there's no address bar to copy from; elsewhere it goes on the clipboard.
async function shareGame(game, button) {
  const url = new URL(location.href);
  url.search = new URLSearchParams({ game: gameSlug(game) });
  const link = url.href;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ title: matchLabel(game), url: link });
    } catch {
      // Dismissing the share sheet throws; nothing to do.
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(link);
    button.textContent = "Link copied";
  } catch {
    button.textContent = "Couldn't copy, use the address bar";
  }
  setTimeout(() => (button.textContent = "Share this game"), 2000);
}

// Tapping a game in a popup picks it; its share button shares it. Leaflet rebuilds a popup's
// content each time it opens, so listen on the map rather than the rows.
map.getContainer().addEventListener("click", (event) => {
  const row = event.target.closest(".popup-games li");
  if (!row) return;
  const game = games[row.dataset.game];
  const share = event.target.closest(".share-game");
  if (share) shareGame(game, share);
  else if (game !== selectedGame) selectGame(game);
});

const allGroundsBounds = L.featureGroup(markers).getBounds().pad(0.1);
map.fitBounds(allGroundsBounds);

// The popup opens straight away, but its pan to fit on screen happens mid-flight and the fly then
// lands with the marker centred, leaving the top of a tall popup above the map. Updating it once
// the fly lands re-runs that pan from where the map actually ended up. It waits for zoomend, not
// moveend: the popup's own pan fires a moveend part way through the fly.
const flyToGround = (groundIndex, game = null) => {
  const marker = markerFor(groundIndex, game);
  map.flyTo(marker.getLatLng(), 15, { duration: 0.8 });
  marker.openPopup();
  // After opening, as opening closes any other popup and that drops the game picked before.
  selectGame(game);
  map.once("zoomend", () => {
    if (!marker.isPopupOpen()) return;
    // Updating rebuilds the popup's content, so the picked game needs marking again.
    marker.getPopup().update();
    highlightSelectedGame();
    scrollSelectedIntoPopup();
  });
  scrollToMapOnPhones();
};

const SITE_TITLE = document.title;

// A game's id in a link: "2026-10-24-dublin-bus-fc-vs-blackrock-college-afc". The date alone
// won't do, as I've been to two games on the same day, and the position in the games list
// changes every time a game is added. Only retitling a game changes its link.
const gameSlug = (game) =>
  `${game.date} ${game.title}`
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// What the address bar is pointing at: the tab showing, a filtered club, the picked game and
// whether its photos are open.
const DEFAULT_TAB = "games";
let activeTab = DEFAULT_TAB;
let selectedClub = null;
let selectedGame = null;
let openGame = null;

// Every row that stands for a game: the games list, a club's games, the records and the open
// popup. (Thumbnails carry data-game too, but they aren't rows.)
const GAME_ROWS = ".game, .club-games li, .records li, .popup-games li";

// Mark the picked game wherever it's listed. Popups and a club's games are rebuilt as they
// open, so this runs again each time one does.
function highlightSelectedGame() {
  document.querySelectorAll(`:is(${GAME_ROWS}).current`).forEach((row) => {
    row.classList.remove("current");
    row.removeAttribute("aria-current");
  });
  if (!selectedGame) return;
  document.querySelectorAll(`:is(${GAME_ROWS})[data-game="${selectedGame.id}"]`).forEach((row) => {
    row.classList.add("current");
    row.setAttribute("aria-current", "true");
  });
}

// A ground I keep going back to has a popup that scrolls, so bring the picked game into view.
function scrollSelectedIntoPopup() {
  document.querySelector(".popup-games li.current")?.scrollIntoView({ block: "nearest" });
}

function selectGame(game) {
  selectedGame = game;
  highlightSelectedGame();
  scrollSelectedIntoPopup();
  syncUrlAndTitle();
}

// "grounds" -> "Grounds", from the tab's own button so there's one source of truth.
const tabLabel = (tab) => document.querySelector(`.tabs button[data-tab="${tab}"]`)?.textContent ?? tab;

// Keep the view in the address bar (?tab=grounds, ?club=Glenville%20FC,
// ?game=2026-04-15-glenville-fc-vs-templeogue-united-fc, &photo=2 while its photos are open)
// so any of it can be shared, and put whatever is in front in the tab title.
function syncUrlAndTitle() {
  // A club can only be picked on the Clubs tab, so ?club= already says which tab that is, and
  // the Games tab is where the page starts. Neither needs a ?tab= as well.
  const tabInUrl = activeTab !== DEFAULT_TAB && !selectedClub ? activeTab : null;

  // Open photos win over the picked game: a thumbnail opens them without picking anything.
  const game = openGame ?? selectedGame;
  const photo = openGame && viewing.index + 1;

  const url = new URL(location.href);
  for (const [key, value] of [["tab", tabInUrl], ["club", selectedClub], ["game", game && gameSlug(game)], ["photo", photo]]) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history.replaceState(null, "", url);

  const tabInTitle = activeTab === DEFAULT_TAB ? null : tabLabel(activeTab);
  const inFront = game ? matchLabel(game) : selectedClub ?? tabInTitle;
  document.title = inFront ? `${SITE_TITLE} - ${inFront}` : SITE_TITLE;
}

// "Glenville FC · 5 games  ✕ Show all" button, shown while the map is filtered.
const showAllControl = L.control({ position: "topright" });
showAllControl.onAdd = () => {
  const button = L.DomUtil.create("button", "show-all");
  L.DomEvent.disableClickPropagation(button);
  button.addEventListener("click", clearClubSelection);
  return button;
};

// Show only the grounds where this club played, with counts and popups for that club.
function filterMapToClub(club) {
  map.closePopup();
  selectedClub = club;
  syncUrlAndTitle();
  const visible = [];

  GROUNDS.forEach((ground, i) => {
    const clubGames = gamesByClub[club].filter((game) => game.groundIndex === i);
    // A shared ground's other pins go: filtered, each ground is one pin holding this club's games.
    const [{ marker }, ...others] = groundPins[i];
    others.forEach((pin) => pin.marker.remove());
    if (clubGames.length === 0) {
      marker.remove();
      return;
    }
    // While filtered to a club, every pin shows that club's crest, home or away, not the ground's.
    marker.setIcon(pinIcon(clubGames.length, club, true));
    marker.setPopupContent(popupHtml(ground, clubGames, club));
    marker.addTo(map);
    visible.push(marker);
  });

  showAllControl.remove();
  showAllControl.addTo(map);
  showAllControl.getContainer().innerHTML =
    `<b>${club}</b> · ${plural(gamesByClub[club].length, "game")} &nbsp;✕ Show all`;

  if (visible.length === 1) {
    map.flyTo(visible[0].getLatLng(), 14, { duration: 0.8 });
  } else {
    map.flyToBounds(L.featureGroup(visible).getBounds().pad(0.25), { duration: 0.8, maxZoom: 14 });
  }
  scrollToMapOnPhones();
}

// Put every ground back with its full game count.
function showAllGrounds() {
  map.closePopup();
  selectedClub = null;
  syncUrlAndTitle();
  showAllControl.remove();
  for (const pin of groundPins.flat()) {
    pin.marker.setIcon(pinIconFor(pin));
    pin.marker.setPopupContent(pinPopupFor(pin));
    pin.marker.addTo(map);
  }
  map.flyToBounds(allGroundsBounds, { duration: 0.8 });
}

// ---------- Sidebar header ----------

const firstYear = games.at(-1).date.slice(0, 4);
const lastYear = games[0].date.slice(0, 4);
document.getElementById("subtitle").textContent = `The games that are hard to track · ${firstYear}–${lastYear}`;

document.getElementById("stats").innerHTML = [
  [games.length, "Games"],
  [GROUNDS.length, "Grounds"],
  [clubCount, "Clubs"],
].map(([n, label]) => `<div>${n}<span>${label}</span></div>`).join("");

// ---------- Games tab ----------

const gamesPanel = document.getElementById("games");

function renderGames() {
  const monthCounts = {};
  for (const game of games) {
    const month = monthLabel(game.date);
    monthCounts[month] = (monthCounts[month] || 0) + 1;
  }

  let html = "";
  let currentMonth = "";
  for (const game of games) {
    const month = monthLabel(game.date);
    if (month !== currentMonth) {
      const count = monthCounts[month];
      html += `<div class="month">${month}<span>${count} ${count === 1 ? "game" : "games"}</span></div>`;
      currentMonth = month;
    }
    html += `
      <button class="game" data-ground="${game.groundIndex}" data-game="${game.id}">
        <span class="game-date">${shortDate(game.date)}</span>
        <span>
          <span class="game-title">${matchLabel(game)}</span><br>
          <span class="game-ground">${venueLine(game)}</span>
        </span>
        ${thumbHtml(game)}
      </button>`;
  }
  gamesPanel.innerHTML = html;
}

gamesPanel.addEventListener("click", (event) => {
  const button = event.target.closest(".game");
  if (button) flyToGround(Number(button.dataset.ground), games[button.dataset.game]);
});

// ---------- Clubs tab ----------

const clubsPanel = document.getElementById("clubs");

// Most-seen first, then alphabetical.
const clubNames = Object.keys(gamesByClub).sort(
  (a, b) => gamesByClub[b].length - gamesByClub[a].length || a.localeCompare(b)
);

const crestHtml = (club) =>
  CRESTS[club]
    ? `<img src="${CRESTS[club]}" alt="">`
    : `<span class="badge" style="--badge-colour:${colourFor(club)}">${initials(club)}</span>`;

function renderClubs() {
  const cards = clubNames.map((club) => `
    <button class="club" data-club="${club}">
      ${crestHtml(club)}
      <span class="club-name">${club}</span>
      <span class="club-count">${plural(gamesByClub[club].length, "game")}</span>
      ${clubRecordHtml(club)}
    </button>`).join("");

  const found = clubNames.filter((club) => CRESTS[club]).length;
  clubsPanel.innerHTML = `
    <input class="club-search" type="search" placeholder="Search ${clubNames.length} clubs" aria-label="Search clubs" autocomplete="off">
    <div class="club-grid">${cards}</div>
    <p class="club-none" hidden>No clubs match.</p>
    <p class="hint">${found} of ${clubNames.length} crests found · dashed badges are placeholders</p>`;
}

const clubGrid = () => clubsPanel.querySelector(".club-grid");
const clubSearch = () => clubsPanel.querySelector(".club-search");

// Lowercase with accents dropped, so "st patricks" finds "St. Patrick's" and "ballyfermot" finds
// "Ballyfermot United". Punctuation goes too, and runs of spaces collapse to one.
const searchable = (text) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

// Hide the cards that don't match every word typed, then put the open games list back after
// the selected club's row, since hiding cards moves which row it's on.
function filterClubs() {
  const words = searchable(clubSearch().value).split(" ").filter(Boolean);
  let shown = 0;
  for (const card of clubGrid().querySelectorAll(".club")) {
    const name = searchable(card.dataset.club);
    card.hidden = !words.every((word) => name.includes(word));
    if (!card.hidden) shown++;
  }
  clubsPanel.querySelector(".club-none").hidden = shown > 0;

  clubGrid().querySelector(".club-games")?.remove();
  const selected = clubGrid().querySelector(".club.selected:not([hidden])");
  if (selected) showClubGames(selected);
}

// On phones the page scrolls, not the sidebar, so lift the search to the top of the screen
// while typing: that leaves the results room below it, above the keyboard.
const liftSearchOnPhones = () => {
  if (innerWidth > PHONE_WIDTH) return;
  const top = clubsPanel.getBoundingClientRect().top + scrollY;
  if (scrollY < top) scrollTo({ top });
};

clubsPanel.addEventListener("input", (event) => {
  if (!event.target.matches(".club-search")) return;
  filterClubs();
  liftSearchOnPhones();
});

// Enter picks the club when the search has narrowed it to one; Escape clears the search.
clubsPanel.addEventListener("keydown", (event) => {
  if (!event.target.matches(".club-search")) return;
  if (event.key === "Enter") {
    const visible = clubGrid().querySelectorAll(".club:not([hidden])");
    if (visible.length === 1 && !visible[0].classList.contains("selected")) visible[0].click();
  } else if (event.key === "Escape" && clubSearch().value) {
    event.preventDefault();
    clubSearch().value = "";
    filterClubs();
  }
});

function clearClubSelection() {
  clubGrid().querySelector(".club-games")?.remove();
  clubGrid().querySelectorAll(".club.selected").forEach((card) => card.classList.remove("selected"));
  showAllGrounds();
}

// Insert the club's games list at the end of the row the card is on.
function showClubGames(card) {
  const grid = clubGrid();
  const club = card.dataset.club;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  // Only the cards on show count towards rows, so this still lands right while searching.
  const items = [...grid.querySelectorAll(".club:not([hidden])")];
  const index = items.indexOf(card);
  const rowEnd = Math.min(items.length - 1, index - (index % columns) + columns - 1);

  const panel = document.createElement("div");
  panel.className = "club-games";
  // The grounds where a map pin wears this club's crest, i.e. where I've seen them at home.
  const homeGrounds = GROUNDS.filter((_, i) => groundClubs[i].includes(club));
  const homeLine = homeGrounds.length
    ? `<div class="club-home">${homeGrounds.length > 1 ? "Home grounds" : "Home ground"}: ${homeGrounds
        .map((ground) => `<a href="${mapsUrl(ground)}" target="_blank" rel="noopener">${ground.name} ↗</a>`)
        .join(", ")}</div>`
    : "";
  panel.innerHTML = `<b>${club}</b>${homeLine}<ul>${gamesByClub[club]
    .map((game) => `<li data-ground="${game.groundIndex}" data-game="${game.id}">${shortDate(game.date)} ${game.date.slice(0, 4)} · ${matchLabel(game)} <span class="game-ground">(${venueLine(game)})</span></li>`)
    .join("")}</ul>`;
  items[rowEnd].after(panel);
  highlightSelectedGame();
}

clubsPanel.addEventListener("click", (event) => {
  const gameItem = event.target.closest(".club-games li");
  if (gameItem) {
    flyToGround(Number(gameItem.dataset.ground), games[gameItem.dataset.game]);
    return;
  }

  const card = event.target.closest(".club");
  if (!card) return;

  const wasSelected = card.classList.contains("selected");
  clubGrid().querySelector(".club-games")?.remove();
  clubGrid().querySelectorAll(".club.selected").forEach((c) => c.classList.remove("selected"));

  // Clicking the selected club again clears the filter.
  if (wasSelected) {
    showAllGrounds();
    return;
  }

  selectClub(card);
});

function selectClub(card) {
  card.classList.add("selected");
  filterMapToClub(card.dataset.club);
  showClubGames(card);
}

// ---------- Grounds tab ----------

const groundsPanel = document.getElementById("grounds");

// Every ground A-Z, so a name can be found by scanning. The Numbers tab is where
// they're ranked by how often I've been.
const groundRows = GROUNDS
  .map((ground, groundIndex) => ({
    name: ground.name,
    groundIndex,
    games: ground.games.length,
    // The games are already newest first within a ground once app.js has sorted them.
    latest: ground.games.reduce((newest, game) => (game.date > newest ? game.date : newest), ""),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

function renderGrounds() {
  const rows = groundRows.map(({ name, groundIndex, games, latest }) => `
    <button class="ground" data-ground="${groundIndex}">
      <span class="ground-date">${shortDate(latest)}<br>${latest.slice(0, 4)}</span>
      <span class="ground-name">${name}</span>
      <span class="ground-count">${games > 1 ? plural(games, "game") : ""}</span>
    </button>`).join("");

  const repeat = groundRows.filter((ground) => ground.games > 1).length;
  groundsPanel.innerHTML = `${rows}
    <p class="hint">${plural(GROUNDS.length, "ground")} · ${repeat} I've been back to · the date is my most recent game there</p>`;
}

groundsPanel.addEventListener("click", (event) => {
  const button = event.target.closest(".ground");
  if (button) flyToGround(Number(button.dataset.ground));
});

// ---------- Numbers tab ----------

const numbersPanel = document.getElementById("numbers");

// Games with a known final score, split into the goals each side got. An abandoned game's score
// is only where it stopped, so it's left out.
const scoredGames = games
  .filter((game) => game.score && !game.abandoned)
  .map((game) => {
    const [home, away] = game.score.split(/[\u2013-]/).map(Number);
    return { game, home, away };
  });

const goalsSeen = scoredGames.reduce((total, g) => total + g.home + g.away, 0);
const goalsPerGame = (goalsSeen / scoredGames.length).toFixed(1);
const photoCount = games.reduce((total, game) => total + (game.photos?.length ?? 0), 0);

// Who won, as a scale running from home win through draw to away win.
const RESULTS = [
  ["Home wins", scoredGames.filter((g) => g.home > g.away).length, "home"],
  ["Draws", scoredGames.filter((g) => g.home === g.away).length, "draw"],
  ["Away wins", scoredGames.filter((g) => g.home < g.away).length, "away"],
];

// { key: how many games }, most first, then alphabetical.
const tallyGames = (keyOf) => {
  const counts = {};
  for (const game of games) {
    const key = keyOf(game);
    if (key != null) counts[key] = (counts[key] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

const groundCounts = tallyGames((game) => game.groundName);
const competitionCounts = tallyGames((game) => game.competition ?? "Not known");
const monthCounts = tallyGames((game) => Number(game.date.slice(5, 7)));

// The game with the most of something; ties go to the most recent, as games are newest first.
const gameWithMost = (valueOf) =>
  scoredGames.reduce((best, g) => (valueOf(g) > valueOf(best) ? g : best));

// One row: name, a bar of its share of the biggest value, the count. Rows with a ground fly there.
const barRow = (label, count, max, groundIndex) => `
  <li${groundIndex === undefined ? "" : ` data-ground="${groundIndex}" tabindex="0" role="button"`}>
    <span class="bar-label">${label}</span>
    <span class="bar-track"><span class="bar-fill" style="width:${(count / max) * 100}%"></span></span>
    <span class="bar-value">${count}</span>
  </li>`;

const barList = (rows, groundIndexOf) => {
  const max = Math.max(...rows.map(([, count]) => count));
  return `<ul class="bars">${rows
    .map(([label, count]) => barRow(label, count, max, groundIndexOf?.(label)))
    .join("")}</ul>`;
};

// A column per month, so the season's shape and the gaps in it are visible at a glance.
// Only the busiest month is labelled; the rest are in each column's tooltip.
const monthStrip = () => {
  const byMonth = Object.fromEntries(monthCounts);
  const busiest = Math.max(...Object.values(byMonth));
  const months = Array.from({ length: 12 }, (_, i) => ({
    name: new Date(2000, i, 1).toLocaleDateString("en-IE", { month: "long" }),
    count: byMonth[i + 1] || 0,
  }));

  const columns = months.map(({ name, count }) => `
      <div class="column" title="${name}: ${plural(count, "game")}">
        <span class="column-value">${count === busiest ? count : ""}</span>
        <span class="column-track"><span class="column-fill" style="height:${(count / busiest) * 100}%"></span></span>
        <span class="column-label">${name[0]}</span>
      </div>`);

  const spoken = months.map(({ name, count }) => `${name} ${count}`).join(", ");
  return `<div class="columns" role="img" aria-label="Games by month: ${spoken}">${columns.join("")}</div>`;
};

const recordRow = (label, { game, home, away }, note) => `
  <li data-ground="${game.groundIndex}" data-game="${game.id}" tabindex="0" role="button">
    <span class="record-label">${label}</span>
    <span class="record-game">${matchLabel(game)}</span>
    <span class="record-note">${note(home, away)}</span>
  </li>`;

function renderNumbers() {
  const section = (title, note, body) =>
    `<h3 class="section">${title}${note ? `<span>${note}</span>` : ""}</h3>${body}`;

  const resultsTotal = RESULTS.reduce((total, [, count]) => total + count, 0);

  numbersPanel.innerHTML = `
    <div class="stats">
      ${[[goalsSeen, "Goals"], [goalsPerGame, "A game"], [photoCount, "Photos"]]
        .map(([value, label]) => `<div>${value}<span>${label}</span></div>`)
        .join("")}
    </div>

    ${section("Records", null, `<ul class="records">
      ${recordRow("Most goals", gameWithMost((g) => g.home + g.away), (h, a) => `${h + a} goals`)}
      ${recordRow("Biggest win", gameWithMost((g) => Math.abs(g.home - g.away)), (h, a) => `by ${Math.abs(h - a)}`)}
    </ul>`)}

    ${section("Who won", `${scoredGames.length} games with a score`, `
      <ul class="split">
        ${RESULTS.map(([label, count, slot]) => `
          <li>
            <span class="swatch" data-result="${slot}"></span>
            <span class="bar-label">${label}</span>
            <span class="bar-value">${count}</span>
          </li>`).join("")}
      </ul>
      <div class="split-bar" role="img" aria-label="${RESULTS.map(([label, count]) => `${label} ${count}`).join(", ")}">
        ${RESULTS.map(([, count, slot]) => `<span data-result="${slot}" style="width:${(count / resultsTotal) * 100}%"></span>`).join("")}
      </div>`)}

    ${section("When I go", "games by month", monthStrip())}

    ${section("Most-visited grounds", "tap to fly there", barList(
      groundCounts.filter(([, count]) => count > 1),
      (name) => GROUNDS.findIndex((ground) => ground.name === name),
    ))}

    ${section("Competitions", null, barList(competitionCounts))}`;
}

// Flying to a ground works from a grounds bar or a record.
const flyFromNumbers = (event) => {
  const row = event.target.closest("[data-ground]");
  if (!row || (event.type === "keydown" && event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  flyToGround(Number(row.dataset.ground), games[row.dataset.game]);
};
numbersPanel.addEventListener("click", flyFromNumbers);
numbersPanel.addEventListener("keydown", flyFromNumbers);

// ---------- Photo viewer ----------

const lightbox = document.getElementById("lightbox");
const lightboxImage = lightbox.querySelector("img");
const lightboxCaption = lightbox.querySelector("p");
let viewing = { game: null, index: 0 };

function showPhoto(index) {
  const { photos } = viewing.game;
  viewing.index = (index + photos.length) % photos.length;
  lightboxImage.src = photoUrl(photos[viewing.index]);
  lightboxImage.alt = `${matchLabel(viewing.game)}, photo ${viewing.index + 1} of ${photos.length}`;
  lightboxCaption.textContent = viewing.game.caption + (photos.length > 1 ? ` · ${viewing.index + 1} of ${photos.length}` : "");
  lightbox.classList.toggle("single", photos.length === 1);
  if (openGame) syncUrlAndTitle();
}

function openPhotos(game, index = 0) {
  viewing = { game, index: 0 };
  openGame = game;
  showPhoto(index);
  lightbox.showModal();
}

// Covers every way out of the photos: the close button, the backdrop and Escape.
lightbox.addEventListener("close", () => {
  openGame = null;
  syncUrlAndTitle();
});

// Capture phase, so tapping a thumbnail opens the photos instead of also flying to the ground.
const openFromThumb = (event) => {
  const thumb = event.target.closest?.(".thumb");
  if (!thumb || (event.type === "keydown" && event.key !== "Enter" && event.key !== " ")) return;
  event.preventDefault();
  event.stopPropagation();
  openPhotos(games[thumb.dataset.game]);
};
document.addEventListener("click", openFromThumb, true);
document.addEventListener("keydown", openFromThumb, true);

lightbox.addEventListener("click", (event) => {
  if (event.target.closest(".lightbox-prev")) showPhoto(viewing.index - 1);
  else if (event.target.closest(".lightbox-next")) showPhoto(viewing.index + 1);
  else if (event.target === lightbox || event.target.closest(".lightbox-close")) lightbox.close();
});

lightbox.addEventListener("keydown", (event) => {
  if (event.key === "ArrowLeft") showPhoto(viewing.index - 1);
  if (event.key === "ArrowRight") showPhoto(viewing.index + 1);
});

// Swipe left or right on phones.
let touchStartX = null;
lightbox.addEventListener("touchstart", (event) => (touchStartX = event.touches[0].clientX), { passive: true });
lightbox.addEventListener("touchend", (event) => {
  const dx = event.changedTouches[0].clientX - touchStartX;
  if (Math.abs(dx) > 50 && viewing.game.photos.length > 1) showPhoto(viewing.index + (dx < 0 ? 1 : -1));
});

// ---------- Tabs ----------

const panels = { games: gamesPanel, clubs: clubsPanel, grounds: groundsPanel, numbers: numbersPanel };

function switchTab(name) {
  activeTab = name;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name));
  for (const [tab, panel] of Object.entries(panels)) panel.hidden = tab !== name;
  syncUrlAndTitle();
}

document.querySelector(".tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("button");
  if (!tab) return;
  switchTab(tab.dataset.tab);

  // Leaving the Clubs tab drops any club filter, so every ground is back on the map.
  if (tab.dataset.tab !== "clubs" && clubGrid().querySelector(".club.selected")) clearClubSelection();
});

// ---------- Start ----------

renderGames();
renderClubs();
renderGrounds();
renderNumbers();

// Opened from a shared link? Jump straight to that club (name match ignores case). A club
// takes precedence over any ?tab=, because picking one only means something on the Clubs tab.
const shared = new URLSearchParams(location.search);
const sharedClub = shared.get("club")?.toLowerCase();
const sharedCard = sharedClub && [...clubsPanel.querySelectorAll(".club")].find((c) => c.dataset.club.toLowerCase() === sharedClub);
const sharedTab = shared.get("tab")?.toLowerCase();

if (sharedCard) {
  switchTab("clubs");
  selectClub(sharedCard);
  // A club near the end of the grid would be out of sight below the fold, so bring it into the
  // middle of the sidebar (clear of the sticky search box). Not on phones: there the page itself
  // scrolls, and the map up top showing the club's grounds is what the link is for.
  if (!matchMedia("(max-width: 760px)").matches) sharedCard.scrollIntoView({ block: "center" });
} else if (sharedTab && Object.hasOwn(panels, sharedTab)) {
  switchTab(sharedTab);
}

// Shared link to a game: fly to its ground with the game picked, and open its photos when the
// link has a ?photo=. Photos open over any tab, so this is last and doesn't care which one is
// showing. On the Games tab the game's row is brought into the middle of the sidebar, as a
// game from a while back would be well below the fold (not on phones, as for a club).
const sharedSlug = shared.get("game")?.toLowerCase();
const sharedGame = sharedSlug && games.find((game) => gameSlug(game) === sharedSlug);
if (sharedGame) {
  flyToGround(sharedGame.groundIndex, sharedGame);
  if (activeTab === DEFAULT_TAB && !matchMedia("(max-width: 760px)").matches) {
    gamesPanel.querySelector(`.game[data-game="${sharedGame.id}"]`)?.scrollIntoView({ block: "center" });
  }
  const sharedPhoto = Number(shared.get("photo"));
  if (sharedPhoto >= 1 && sharedGame.photos?.length) openPhotos(sharedGame, Math.min(sharedPhoto, sharedGame.photos.length) - 1);
}

// Leave the address bar describing what's actually on screen, dropping anything that didn't resolve.
syncUrlAndTitle();
